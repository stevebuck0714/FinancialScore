import {
  CUSTOMER_ORDER_HISTORY_DATASET_ID,
  CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID,
  getCatalogDataset,
  INCOME_STATEMENT_BENCHMARK_DATASET_ID,
  PRODUCT_MONTHLY_FORECAST_DATASET_ID,
  PRODUCT_MONTHLY_REVENUE_DATASET_ID,
  VENDOR_DUTIES_TARIFFS_DATASET_ID,
} from './catalog';
import { loadAvailableDatasetIds } from './catalog/availability';
import { loadCompanyCatalog } from './catalog/company';
import { planVisualization } from './ai/planner';
import { suggestedQuestions } from './ai/suggestions';
import { toLegacyPreviewPayload } from './engine/legacy-payload';
import { runSpec } from './engine/run';
import { describeSpec, specToReportConfig, type ShowYourWork } from './spec/display';
import { SPEC_VERSION, type VisualizationSpec } from './spec/schema';
import { validateSpec } from './spec/validate';

const CHART_TYPES = new Set(['line', 'multi_line', 'bar', 'grouped_bar', 'stacked_bar', 'combo', 'table', 'pie']);
const MAX_QUESTION_LENGTH = 1000;
/** Matches the spec's `question` limit. */
const MAX_SAVED_REQUEST_LENGTH = 2000;

export type AskRequest = {
  companyId: string;
  userId: string | null;
  question: unknown;
  history: unknown;
  previousSpec: unknown;
  preferredChartType: unknown;
};

export type QueryField = {
  key: string;
  label: string;
  role: 'dimension' | 'measure' | 'date';
  type: string;
  aggregations: string[];
};

export type AskAnswer =
  | {
      status: 'ok';
      summary: string;
      spec: VisualizationSpec;
      reportConfig: Record<string, unknown>;
      preview: Record<string, unknown>;
      showYourWork: ShowYourWork;
      /** The dataset's fields, for editing the query by hand. */
      queryFields: QueryField[];
    }
  | { status: 'clarify' | 'unsupported'; message: string };

export class AskInputError extends Error {}

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * A current income-statement benchmark request needs a known latest financial
 * month, rather than today's calendar date. It also needs a row for every
 * statement line, which a generic chart's six-measure limit cannot represent.
 */
export function currentIncomeStatementBenchmarkSpec(question: string): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const asksForCurrent = /\b(current|latest|most recent)\b/.test(normalized);
  const asksForIncomeStatement = /\b(income statement|p&l|profit and loss)\b/.test(normalized);
  const asksForBenchmark = /\b(benchmark|benchmarks|industry|peer|peers)\b/.test(normalized);
  if (!asksForCurrent || !asksForIncomeStatement || !asksForBenchmark) return null;

  return {
    specVersion: SPEC_VERSION,
    title: 'Full Current Income Statement Benchmark Table',
    description: 'Latest available month: all income-statement lines compared with industry five-year benchmarks as a percentage of revenue.',
    question,
    dataset: INCOME_STATEMENT_BENCHMARK_DATASET_ID,
    mode: 'detail',
    filters: [],
    columns: ['line', 'company', 'industry', 'difference', 'assessment'],
    visualization: { type: 'table' },
    sort: [],
    limit: 20,
  };
}

/** A common, unambiguous top-customer trend request that should not depend on planner phrasing. */
export function topCustomersRevenueTrendSpec(question: string): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const match = /\btop\s+(\d+)\s+customers?\b/.exec(normalized);
  const months = /\b(?:last|past)\s+(\d+)\s+months?\b/.exec(normalized);
  if (!match || !months || !/\b(monthly|by month|month by month)\b/.test(normalized) || !/\b(revenue|sales)\b/.test(normalized)) return null;
  const limit = Math.min(Math.max(Number(match[1]), 1), 20);
  const amount = Math.min(Math.max(Number(months[1]), 1), 120);
  return {
    specVersion: SPEC_VERSION,
    title: `Top ${limit} Customers: Monthly Revenue`,
    description: `Monthly revenue for the top ${limit} customers by total revenue over the latest ${amount} months.`,
    question,
    dataset: 'customer_sales',
    mode: 'aggregate',
    filters: [],
    measures: [{ field: 'revenue', aggregation: 'sum' }],
    dimensions: ['customerName'],
    timeGrain: 'month',
    dateRange: { type: 'relative', amount, unit: 'month', anchor: 'latest_data' },
    visualization: { type: 'multi_line' },
    sort: [],
    limit,
  };
}

export function monthlyCustomerOrderTrendSpec(question: string, previous: VisualizationSpec | null): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const months = /\b(?:last|past|previous)\s+(\d+)\s+months?\b/.exec(normalized);
  const asksForOrderValue = /\border value\b/.test(normalized);
  const asksForDistinctOrderCount = /\b(order count|count of distinct (?:customer )?orders?|distinct (?:customer )?orders?|number of (?:distinct )?(?:customer )?orders?)\b/.test(normalized);
  const asksForMonthlyOrders =
    /\b(monthly|by month|month by month)\b/.test(normalized)
    && /\borders?\b/.test(normalized)
    && (asksForOrderValue || asksForDistinctOrderCount);
  const previousIsOrderTrend = previous?.mode === 'aggregate'
    && (previous.dataset === 'customer_orders' || previous.dataset === CUSTOMER_ORDER_HISTORY_DATASET_ID)
    && previous.timeGrain === 'month'
    && previous.measures.some((measure) => measure.field === 'orderId' && measure.aggregation === 'count_distinct')
    && previous.filters.some((filter) => filter.field === 'customerName' && filter.operator === 'contains');
  if (!asksForMonthlyOrders && !(months && previousIsOrderTrend)) return null;

  const customer = previousIsOrderTrend
    ? String(previous.filters.find((filter) => filter.field === 'customerName')?.value || '').trim()
    : /\b(?:for|by)\s+(.+?)\s+(?:over\s+)?(?:the\s+)?(?:last|past|previous)\s+\d+\s+months?\b/i.exec(question)?.[1]?.trim();
  const amount = Math.min(Math.max(Number(months?.[1] || 12), 1), 120);
  if (!customer) return null;
  const includeOrderValue = asksForOrderValue || (previousIsOrderTrend && previous.measures.some((measure) => measure.field === 'contractValue' && measure.aggregation === 'sum'));
  const includeOrderCount = asksForDistinctOrderCount || previousIsOrderTrend;
  const measures = [
    ...(includeOrderValue ? [{ field: 'contractValue', aggregation: 'sum' as const, label: 'Order value', axis: 'left' as const }] : []),
    ...(includeOrderCount ? [{ field: 'orderId', aggregation: 'count_distinct' as const, label: 'Distinct orders', axis: includeOrderValue ? 'right' as const : 'left' as const }] : []),
  ];
  if (!measures.length) return null;
  const titlePrefix = includeOrderValue && includeOrderCount ? 'Monthly Orders' : 'Distinct Orders';
  const descriptionMetrics = includeOrderValue && includeOrderCount ? 'order value and distinct order count' : 'count of distinct customer orders';
  const isCustomerGroup = /\bgroup\b/i.test(customer);
  return {
    specVersion: SPEC_VERSION,
    title: `${titlePrefix} – ${customer} (${amount} Months)`.slice(0, 120),
    description: `Monthly ${descriptionMetrics} for ${customer} over the last ${amount} months of available data, shown as bars.`,
    question,
    dataset: isCustomerGroup ? CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID : CUSTOMER_ORDER_HISTORY_DATASET_ID,
    mode: 'aggregate',
    filters: [{ field: isCustomerGroup ? 'customerGroup' : 'customerName', operator: 'contains', value: customer }],
    measures,
    dimensions: [],
    timeGrain: 'month',
    dateRange: { type: 'relative', amount, unit: 'month', anchor: 'latest_data' },
    visualization: { type: 'bar' },
    sort: [],
    limit: amount,
  };
}

/** Product revenue uses a normalized monthly adapter, so route common trend requests directly to it. */
export function topProductsRevenueTrendSpec(question: string): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const match = /\btop\s+(\d+)\s+(?:products?|items?|skus?|parts?)\b/.exec(normalized);
  const months = /\b(?:last|past)\s+(\d+)\s+months?\b/.exec(normalized);
  if (!match || !months || !/\b(monthly|by month|month by month)\b/.test(normalized) || !/\b(revenue|sales)\b/.test(normalized)) return null;
  const limit = Math.min(Math.max(Number(match[1]), 1), 100);
  const amount = Math.min(Math.max(Number(months[1]), 1), 120);
  return {
    specVersion: SPEC_VERSION,
    title: `Top ${limit} Products: Monthly Revenue`,
    description: `Monthly actual revenue for the top ${limit} products by total revenue over the latest ${amount} months.`,
    question,
    dataset: PRODUCT_MONTHLY_REVENUE_DATASET_ID,
    mode: 'aggregate',
    filters: [],
    measures: [{ field: 'actualRevenue', aggregation: 'sum' }],
    dimensions: ['itemSku'],
    timeGrain: 'month',
    dateRange: { type: 'relative', amount, unit: 'month', anchor: 'latest_data' },
    visualization: { type: 'multi_line' },
    sort: [],
    limit,
  };
}

export function productForecastActualTrendSpec(question: string): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const months = /\b(?:last|past)\s+(\d+)\s+months?\b/.exec(normalized);
  const hasProduct = /\b(products?|items?|skus?|parts?)\b/.test(normalized);
  const hasForecast = /\bforecast|estimated|plan\b/.test(normalized);
  const hasActual = /\bactual|shipped|shipments\b/.test(normalized);
  if (!months || !hasProduct || !hasForecast || !hasActual) return null;
  const amount = Math.min(Math.max(Number(months[1]), 1), 120);
  return {
    specVersion: SPEC_VERSION,
    title: 'Product Forecast vs. Actual',
    description: `Monthly product forecast quantity and actual quantity over the latest ${amount} months.`,
    question,
    dataset: PRODUCT_MONTHLY_FORECAST_DATASET_ID,
    mode: 'aggregate',
    filters: [],
    measures: [{ field: 'forecastQty', aggregation: 'sum', label: 'Forecast quantity' }, { field: 'actualQty', aggregation: 'sum', label: 'Actual quantity' }],
    dimensions: [],
    timeGrain: 'month',
    dateRange: { type: 'relative', amount, unit: 'month', anchor: 'latest_data' },
    visualization: { type: 'multi_line' },
    sort: [],
    limit: 120,
  };
}

/** Vendor duties/tariffs are a curated operational data product, not AP bill charge types. */
export function topVendorDutiesTariffsSpec(question: string): VisualizationSpec | null {
  const normalized = question.toLowerCase();
  const hasDutyOrTariff = /\bdut(?:y|ies)\b|\btariffs?\b/.test(normalized);
  const hasVendor = /\bvendors?\b|\bsuppliers?\b/.test(normalized);
  if (!hasDutyOrTariff || !hasVendor) return null;
  const top = /\btop\s+(\d+)\b/.exec(normalized);
  const limit = Math.min(Math.max(Number(top?.[1] || 10), 1), 100);
  return {
    specVersion: SPEC_VERSION,
    title: `Top ${limit} Vendors: Duties & Tariffs`,
    description: `Separate duty and tariff amounts for the top ${limit} vendors ranked by associated item volume.`,
    question,
    dataset: VENDOR_DUTIES_TARIFFS_DATASET_ID,
    mode: 'aggregate',
    filters: [],
    measures: [
      { field: 'dutyAmount', aggregation: 'sum', label: 'Duties' },
      { field: 'tariffAmount', aggregation: 'sum', label: 'Tariffs' },
    ],
    dimensions: ['vendorName'],
    visualization: { type: 'grouped_bar' },
    sort: [],
    limit,
  };
}

export async function loadAskSuggestions(companyId: string): Promise<string[]> {
  return suggestedQuestions(await loadAvailableDatasetIds(companyId));
}

export async function answerQuestion(request: AskRequest): Promise<AskAnswer> {
  const question = cleanText(request.question, MAX_QUESTION_LENGTH);
  if (!question) throw new AskInputError('Ask a question about your data first.');
  const history = Array.isArray(request.history)
    ? request.history.map((item) => cleanText(item, MAX_QUESTION_LENGTH)).filter(Boolean)
    : [];
  const preferredChartType = CHART_TYPES.has(String(request.preferredChartType)) ? String(request.preferredChartType) : null;

  const [availableDatasetIds, catalog] = await Promise.all([
    loadAvailableDatasetIds(request.companyId),
    loadCompanyCatalog(request.companyId),
  ]);
  const previous = request.previousSpec ? validateSpec(request.previousSpec, catalog) : null;
  const benchmarkSpec = currentIncomeStatementBenchmarkSpec(question);
  const customerTrendSpec = topCustomersRevenueTrendSpec(question);
  const orderTrendSpec = monthlyCustomerOrderTrendSpec(question, previous && previous.ok ? previous.spec : null);
  const productTrendSpec = topProductsRevenueTrendSpec(question);
  const productForecastTrendSpec = productForecastActualTrendSpec(question);
  const vendorDutiesTariffsSpec = topVendorDutiesTariffsSpec(question);
  const directSpec = benchmarkSpec || customerTrendSpec || orderTrendSpec || productTrendSpec || productForecastTrendSpec || vendorDutiesTariffsSpec;
  const plan = directSpec
    ? {
        status: 'ok' as const,
        spec: directSpec,
        summary: benchmarkSpec
          ? 'Latest available income statement benchmark comparison: every statement line, company versus industry, as a percentage of revenue.'
          : customerTrendSpec
            ? `Monthly revenue trend for the top ${customerTrendSpec.limit} customers over the requested period.`
            : orderTrendSpec
              ? `Monthly order value and distinct order count for the selected customer over the requested period.`
            : productTrendSpec
              ? `Monthly actual-revenue trend for the top ${productTrendSpec.limit} products over the requested period.`
              : productForecastTrendSpec
                ? 'Monthly product forecast quantity compared with actual quantity over the requested period.'
                : `Separate duty and tariff amounts for the top ${vendorDutiesTariffsSpec!.limit} vendors by associated item volume.`,
      }
    : await planVisualization({
        companyId: request.companyId,
        userId: request.userId,
        question,
        history,
        previousSpec: previous && previous.ok ? previous.spec : null,
        preferredChartType,
        availableDatasetIds,
        catalog,
      });
  if (plan.status !== 'ok') return plan;

  const conversation = [...history, question].join(' · ').slice(0, MAX_SAVED_REQUEST_LENGTH);
  return buildAnswer(request.companyId, { ...plan.spec, question: conversation }, plan.summary, catalog);
}

/** Runs a query the user edited directly; no AI is involved. */
export async function answerEditedSpec(companyId: string, input: unknown): Promise<AskAnswer> {
  const catalog = await loadCompanyCatalog(companyId);
  const parsed = validateSpec(input, catalog);
  if (parsed.ok === false) throw new AskInputError(parsed.errors.join(' '));
  return buildAnswer(companyId, parsed.spec, parsed.spec.description || 'Query edited directly.', catalog);
}

async function buildAnswer(companyId: string, spec: VisualizationSpec, summary: string, catalog: Awaited<ReturnType<typeof loadCompanyCatalog>>): Promise<AskAnswer> {
  const conversation = spec.question || '';
  const dataset = catalog.find((item) => item.id === spec.dataset) || getCatalogDataset(spec.dataset)!;
  const result = await runSpec(companyId, spec);
  const reportConfig = specToReportConfig(spec, dataset, conversation, catalog);
  if (spec.mode === 'aggregate' && spec.timeGrain && spec.dimensions.length === 1) {
    const dimension = spec.dimensions[0];
    const measure = spec.measures[0];
    const field = dataset.fields.find((item) => item.key === measure.field);
    const series = Array.from(new Set(result.rows.map((row) => String(row[dimension] || 'Unassigned')))).map((name) => ({
      field: name,
      label: name,
      format: measure.format || field?.format || 'number',
      aggregation: measure.aggregation,
      axis: 'left',
    }));
    reportConfig.series = series;
  }
  return {
    status: 'ok',
    summary,
    spec,
    reportConfig,
    preview: { ...toLegacyPreviewPayload(spec, dataset, result), dataAsOf: result.meta.dataAsOf, warnings: result.meta.warnings },
    showYourWork: describeSpec(spec, dataset, result, catalog),
    queryFields: dataset.fields
      .filter((field) => field.sensitivity !== 'restricted')
      .map((field) => ({ key: field.key, label: field.label, role: field.role, type: field.type, aggregations: field.aggregations })),
  };
}
