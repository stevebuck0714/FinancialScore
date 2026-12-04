import { getOpenAiClient } from '@/lib/ai-gateway';
import { createModelText } from '@/lib/openai-helpers';
import { formatEstDate } from '@/lib/time/eastern';
import { FINANCIAL_DATASET_ID, getCatalogDataset, getCatalogField, getPlannerCatalog, type CatalogDataset } from '../catalog';
import { SPEC_VERSION, type VisualizationSpec } from '../spec/schema';
import { validateSpec } from '../spec/validate';
import { insightsModel } from './model';

export type PlannerInput = {
  companyId: string;
  userId: string | null;
  question: string;
  /** Earlier user messages in this conversation, oldest first. Text only. */
  history: string[];
  previousSpec: VisualizationSpec | null;
  preferredChartType: string | null;
  availableDatasetIds: Set<string>;
  catalog: CatalogDataset[];
};

export type PlannerResult =
  | { status: 'ok'; spec: VisualizationSpec; summary: string }
  | { status: 'clarify' | 'unsupported'; message: string };

const MAX_REPAIR_ATTEMPTS = 1;
const MAX_HISTORY_MESSAGES = 6;

const SYSTEM_PROMPT = [
  'You design one chart or table for a business analytics app. You never see the data, only the catalog of datasets and fields.',
  'Return only JSON in one of these shapes:',
  '{"status":"ok","summary":"one sentence describing what the chart shows, with no numbers","spec":{...}}',
  '{"status":"clarify","message":"one short question to the user"} when the request is ambiguous',
  '{"status":"unsupported","message":"why, and what the user could ask instead"} when the catalog cannot answer it',
  'Rules for spec:',
  `- Use these key names exactly: {"specVersion":${SPEC_VERSION},"title":"...","dataset":"<catalog dataset id>","mode":"aggregate","measures":[{"field":"...","aggregation":"sum"}],"dimensions":["..."],"filters":[{"field":"...","operator":"contains","value":"..."}],"sort":[{"field":"...","direction":"desc"}],"limit":10,"visualization":{"type":"bar"}}`,
  '- Use only dataset ids and field keys exactly as given in the catalog.',
  '- mode "aggregate": measures [{field, aggregation, label?, format?, chartType?, axis?, stackGroup?}] (aggregation must be one of that field\'s aggregations), dimensions [at most one field key], timeGrain for trends, sort, limit.',
  '- For a "top N <entity> by <metric> over time" request, use one entity dimension plus a timeGrain. Set limit to N: the engine selects the top N entities over the whole requested period, then shows their monthly trend. Use multi_line for this result.',
  '- Rankings and "top N": one dimension, sort by the measure field descending, limit N (default 10).',
  '- mode "detail" for lists and line items: columns [field keys, at most 16], sort, limit (at most 500). Detail always uses visualization type "table".',
  `- ${FINANCIAL_DATASET_ID}: aggregate only, timeGrain "month", no dimensions, aggregation "sum", dateRange field "monthDate".`,
  '- visualization.type: line or multi_line for trends, bar for rankings and comparisons, pie for a mix across one dimension, combo for bars plus lines (set measure chartType and axis), stacked_bar with a shared stackGroup, table for detail.',
  '- "vs industry", "vs peers" or "benchmark" requests: use the financial_metrics "bench_<metric>" field with its matching "bench_<metric>_industry" field as two measures in a multi_line trend.',
  '- Named customers, vendors, products, orders, and similar: add a filter {field: an entityFields field, operator: "contains", value: the name as the user wrote it}.',
  '- dateRange: {"type":"relative","amount":N,"unit":"month","anchor":"latest_data"} for "last N months" style requests; {"type":"fixed","start":"YYYY-MM-DD","end":"YYYY-MM-DD"} for named periods such as a year or quarter, using today\'s date to resolve "this year" or "last quarter". Omit dateRange when the user gives no period and the dataset is not a trend; default trends to the last 12 months.',
  '- title: short, under 60 characters. question: the user\'s request in their words.',
  '- For a follow-up, start from previousSpec and change only what the user asked for.',
  '- Use preferredChartType only when it fits the request.',
  '- Never include SQL, company identifiers, or values that the user did not provide.',
].join('\n');

function parseJsonObject(text: string): any {
  const cleaned = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI response was not JSON.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** The spec from a planner reply, whether nested under "spec" or written at the top level. */
export function extractPlannedSpec(response: any): unknown {
  if (response?.spec && typeof response.spec === 'object') return response.spec;
  if (!response || typeof response !== 'object' || (!response.dataset && !response.datasetId)) return null;
  const { status: _status, summary: _summary, message: _message, ...spec } = response;
  return spec;
}

/** Maps key names models commonly substitute onto the spec's names. */
export function normalizePlannedSpec(raw: unknown, catalog: CatalogDataset[] | null = null): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const spec: Record<string, any> = { ...(raw as Record<string, unknown>) };
  if (!spec.dataset && typeof spec.datasetId === 'string') spec.dataset = spec.datasetId;
  delete spec.datasetId;
  const dateField = (catalog || []).find((dataset) => dataset.id === String(spec.dataset || ''))?.dateField
    || getCatalogDataset(String(spec.dataset || ''))?.dateField;
  const isTimeKey = (key: unknown) => key === 'period' || key === 'month' || (Boolean(dateField) && key === dateField);
  if (Array.isArray(spec.dimensions)) {
    const timeDimension = spec.dimensions.some(isTimeKey);
    spec.dimensions = spec.dataset === FINANCIAL_DATASET_ID ? [] : spec.dimensions.filter((key: unknown) => !isTimeKey(key));
    if (timeDimension && !spec.timeGrain && spec.dimensions.length === 0) spec.timeGrain = 'month';
  }
  const type = spec.visualization?.type;
  const hasDimension = Array.isArray(spec.dimensions) && spec.dimensions.length > 0;
  if (spec.mode === 'aggregate' && !spec.timeGrain && !hasDimension
    && (spec.dataset === FINANCIAL_DATASET_ID || type === 'line' || type === 'multi_line')) {
    spec.timeGrain = 'month';
  }
  if (Array.isArray(spec.sort) && spec.timeGrain) {
    spec.sort = spec.sort.filter((item: any) => !isTimeKey(item?.field));
  }
  if (Array.isArray(spec.sort)) {
    spec.sort = spec.sort.map((item: any) => {
      if (!item || typeof item !== 'object' || item.direction || !item.order) return item;
      const { order, ...rest } = item;
      return { ...rest, direction: String(order).toLowerCase() };
    });
  }
  return spec;
}

function referencedFields(spec: VisualizationSpec): string[] {
  const keys = [
    ...spec.filters.flatMap((filter) => [filter.field, ...(filter.fields || [])]),
    ...spec.sort.map((item) => item.field),
    ...(spec.dateRange?.field ? [spec.dateRange.field] : []),
  ];
  if (spec.mode === 'aggregate') keys.push(...spec.measures.map((measure) => measure.field), ...spec.dimensions);
  else keys.push(...spec.columns);
  return keys;
}

/** Ask-specific rules on top of spec validation: what the planner may request and what the page can draw. */
export function checkPlannedSpec(spec: VisualizationSpec, dataset: CatalogDataset, availableDatasetIds: Set<string>): string[] {
  const errors: string[] = [];
  if (!dataset.listed || !availableDatasetIds.has(dataset.id)) {
    errors.push(`dataset: ${dataset.id} is not available for this company`);
  }
  referencedFields(spec).forEach((key) => {
    if (key === 'period') return;
    if (getCatalogField(dataset, key)?.sensitivity !== 'normal') errors.push(`${key}: this field cannot be used here`);
  });
  const type = spec.visualization.type;
  if (spec.mode === 'detail' && type !== 'table') errors.push('visualization.type: detail specs must use "table"');
  if (spec.mode === 'aggregate') {
    if ((type === 'line' || type === 'multi_line') && !spec.timeGrain) errors.push(`visualization.type: ${type} needs a timeGrain`);
    if (type === 'pie' && spec.dimensions.length === 0 && spec.measures.length < 2) {
      errors.push('visualization.type: pie needs a dimension or at least two measures');
    }
  }
  return errors;
}

async function callPlanner(input: PlannerInput, repair: { attempt: unknown; errors: string[] } | null): Promise<any> {
  const payload = {
    today: formatEstDate(),
    question: input.question,
    earlierQuestions: input.history.slice(-MAX_HISTORY_MESSAGES),
    previousSpec: input.previousSpec,
    preferredChartType: input.preferredChartType,
    ...(repair ? { previousAttempt: repair.attempt, fixTheseErrors: repair.errors } : {}),
  };
  const result = await createModelText({
    openai: getOpenAiClient(),
    model: insightsModel(),
    temperature: 0.1,
    maxTokens: 1400,
    promptCaching: true,
    usage: { feature: 'custom_reports', companyId: input.companyId, userId: input.userId, route: '/api/corelytics-insights/ask' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'system', content: `Catalog:\n${JSON.stringify(getPlannerCatalog(input.availableDatasetIds, input.catalog))}` },
      { role: 'user', content: JSON.stringify(payload) },
    ],
  });
  return parseJsonObject(result.text);
}

/** Turns a question into a validated spec. The AI sees catalog metadata only, never data. */
export async function planVisualization(input: PlannerInput): Promise<PlannerResult> {
  let repair: { attempt: unknown; errors: string[] } | null = null;
  for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt += 1) {
    const response = await callPlanner(input, repair);
    if (response?.status === 'clarify' || response?.status === 'unsupported') {
      return { status: response.status, message: String(response.message || 'Try rephrasing the question.').slice(0, 500) };
    }
    const plannedSpec = extractPlannedSpec(response);
    const candidate = { ...normalizePlannedSpec(plannedSpec, input.catalog), specVersion: SPEC_VERSION, question: input.question };
    const validation = validateSpec(candidate, input.catalog);
    const errors = 'errors' in validation
      ? validation.errors
      : checkPlannedSpec(validation.spec, validation.dataset, input.availableDatasetIds);
    if (errors.length === 0 && validation.ok) {
      return { status: 'ok', spec: validation.spec, summary: String(response?.summary || validation.spec.title).slice(0, 300) };
    }
    console.warn('Corelytics Insights: planned spec rejected', { attempt, errors, spec: plannedSpec });
    repair = { attempt: plannedSpec, errors };
  }
  return {
    status: 'unsupported',
    message: 'I could not build a valid chart for that from the available data. Try naming the measure and how to group it, for example "revenue by month for the last 12 months".',
  };
}
