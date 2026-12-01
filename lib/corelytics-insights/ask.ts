import { getCatalogDataset } from './catalog';
import { loadAvailableDatasetIds } from './catalog/availability';
import { planVisualization } from './ai/planner';
import { suggestedQuestions } from './ai/suggestions';
import { toLegacyPreviewPayload } from './engine/legacy-payload';
import { runSpec } from './engine/run';
import { describeSpec, specToReportConfig, type ShowYourWork } from './spec/display';
import type { VisualizationSpec } from './spec/schema';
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

export type AskAnswer =
  | {
      status: 'ok';
      summary: string;
      spec: VisualizationSpec;
      reportConfig: Record<string, unknown>;
      preview: Record<string, unknown>;
      showYourWork: ShowYourWork;
    }
  | { status: 'clarify' | 'unsupported'; message: string };

export class AskInputError extends Error {}

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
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
  const previous = request.previousSpec ? validateSpec(request.previousSpec) : null;
  const preferredChartType = CHART_TYPES.has(String(request.preferredChartType)) ? String(request.preferredChartType) : null;

  const availableDatasetIds = await loadAvailableDatasetIds(request.companyId);
  const plan = await planVisualization({
    companyId: request.companyId,
    userId: request.userId,
    question,
    history,
    previousSpec: previous && previous.ok ? previous.spec : null,
    preferredChartType,
    availableDatasetIds,
  });
  if (plan.status !== 'ok') return plan;

  const conversation = [...history, question].join(' · ').slice(0, MAX_SAVED_REQUEST_LENGTH);
  const spec: VisualizationSpec = { ...plan.spec, question: conversation };
  const dataset = getCatalogDataset(spec.dataset)!;
  const result = await runSpec(request.companyId, spec);
  return {
    status: 'ok',
    summary: plan.summary,
    spec,
    reportConfig: specToReportConfig(spec, dataset, conversation),
    preview: { ...toLegacyPreviewPayload(spec, dataset, result), dataAsOf: result.meta.dataAsOf },
    showYourWork: describeSpec(spec, dataset, result),
  };
}
