import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { getOpenAiClient } from '@/lib/ai-gateway';
import { createModelText } from '@/lib/openai-helpers';
import { loadCompanyCatalog, loadCompanyCatalogDataset } from '../catalog/company';
import { insightsModel } from '../ai/model';
import { toLegacyPreviewPayload } from '../engine/legacy-payload';
import { runSpec } from '../engine/run';
import { aggregateLimit, detailLimit } from '../engine/sql';
import { describeSpec } from '../spec/display';
import { INSIGHT_EXPLANATION_KEY, savedInsightSpec } from '../spec/saved';
import type { VisualizationSpec } from '../spec/schema';
import { validateSpec } from '../spec/validate';
import { buildExplainInput, computeFacts, deterministicSummary } from './facts';
import { unverifiedNumbers } from './verify';

export type InsightExplanation = {
  text: string;
  /** "ai" when the AI wrote it and every number checked out; "summary" for the template fallback. */
  source: 'ai' | 'summary';
  generatedAt: string;
  dataAsOf: string | null;
};

export class ExplainInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_EXPLANATION_LENGTH = 900;

const SYSTEM_PROMPT = [
  'You explain one business chart to the company\'s managers in 2 to 4 plain sentences.',
  'Use only the facts provided. Lead with what matters most, such as the overall level, the direction of change, and the biggest contributors.',
  'Copy numbers exactly as written in the facts, or round them (for example $1,923,456 can become $1.9M). Never calculate a new number.',
  'Do not guess at causes, give advice, or mention anything not in the facts. No markdown, no bullet points.',
  'Return only JSON: {"explanation":"..."}',
].join('\n');

async function writeWithAi(input: {
  companyId: string;
  userId: string | null;
  title: string;
  question: string | undefined;
  dateRange: string;
  facts: string[];
  fixTheseNumbers?: string[];
}): Promise<string> {
  const result = await createModelText({
    openai: getOpenAiClient(),
    model: insightsModel(),
    temperature: 0.2,
    maxTokens: 500,
    usage: { feature: 'custom_reports', companyId: input.companyId, userId: input.userId, route: '/api/corelytics-insights/explain' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          chartTitle: input.title,
          question: input.question || null,
          dateRange: input.dateRange,
          facts: input.facts,
          ...(input.fixTheseNumbers ? { yourLastAnswerUsedNumbersNotInTheFacts: input.fixTheseNumbers } : {}),
        }),
      },
    ],
  });
  const cleaned = String(result.text || '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const parsed = start >= 0 && end > start ? JSON.parse(cleaned.slice(start, end + 1)) : null;
  return String(parsed?.explanation || '').replace(/\s+/g, ' ').trim().slice(0, MAX_EXPLANATION_LENGTH);
}

/** Writes an explanation whose every number is checked against the computed facts. */
export async function writeExplanation(input: {
  companyId: string;
  userId: string | null;
  title: string;
  question: string | undefined;
  dateRange: string;
  facts: string[];
}): Promise<{ text: string; source: InsightExplanation['source'] }> {
  const fallback = { text: deterministicSummary(input.facts), source: 'summary' as const };
  let fixTheseNumbers: string[] | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const text = await writeWithAi({ ...input, fixTheseNumbers });
      if (!text) continue;
      const unverified = unverifiedNumbers(text, input.facts);
      if (unverified.length === 0) return { text, source: 'ai' };
      console.warn('Corelytics Insights: explanation rejected for unverified numbers', { attempt, unverified });
      fixTheseNumbers = unverified;
    } catch (error) {
      console.warn('Corelytics Insights: explanation AI call failed', error);
      return fallback;
    }
  }
  return fallback;
}

/**
 * Runs the chart, presents its payload in the company's statement currency, and explains it.
 * `present` applies the same currency presentation the preview route uses.
 */
export async function explainSpec(input: {
  companyId: string;
  userId: string | null;
  spec: VisualizationSpec;
  present: (payload: Record<string, unknown>) => Promise<Record<string, any>>;
}): Promise<InsightExplanation> {
  const dataset = await loadCompanyCatalogDataset(input.companyId, input.spec.dataset);
  if (!dataset) throw new ExplainInputError('This report uses a data source that is no longer available.');
  const result = await runSpec(input.companyId, input.spec);
  if (result.rows.length === 0) {
    return {
      text: 'There is no data in this chart to explain yet.',
      source: 'summary',
      generatedAt: new Date().toISOString(),
      dataAsOf: result.meta.dataAsOf,
    };
  }
  const presented = await input.present(toLegacyPreviewPayload(input.spec, dataset, result));
  const limit = input.spec.mode === 'detail' ? detailLimit(input.spec, dataset) : aggregateLimit(input.spec);
  const explainInput = buildExplainInput(input.spec, result, presented, result.rows.length >= limit);
  if (!explainInput) throw new ExplainInputError('Explanations are not available for this chart layout yet.');
  const currency = String(presented?.currency?.statementCurrency || 'USD');
  const facts = computeFacts(explainInput, currency);
  if (facts.length === 0) throw new ExplainInputError('There is nothing in this chart to explain yet.');
  const written = await writeExplanation({
    companyId: input.companyId,
    userId: input.userId,
    title: input.spec.title,
    question: input.spec.question,
    dateRange: describeSpec(input.spec, dataset, result).dateRange,
    facts,
  });
  return { ...written, generatedAt: new Date().toISOString(), dataAsOf: result.meta.dataAsOf };
}

/** The spec for a saved report, or for an unsaved Ask answer. */
export async function resolveExplainSpec(companyId: string, body: { reportId?: unknown; spec?: unknown }) {
  if (body.reportId) {
    const report = await prisma.customReport.findFirst({
      where: { id: String(body.reportId), companyId },
      select: { id: true, config: true },
    });
    if (!report) throw new ExplainInputError('Report not found.', 404);
    const spec = savedInsightSpec(report.config, await loadCompanyCatalog(companyId));
    if (!spec) throw new ExplainInputError('Explanations are available for reports built with Ask. Use Edit to rebuild this report, then save it.');
    return { spec, reportId: report.id };
  }
  const validation = validateSpec(body.spec, await loadCompanyCatalog(companyId));
  if (!validation.ok) throw new ExplainInputError('This chart could not be explained.');
  return { spec: validation.spec, reportId: null };
}

/** Stores the explanation on the report without touching its updatedAt or its spec fingerprint. */
export async function saveReportExplanation(companyId: string, reportId: string, explanation: InsightExplanation): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "CustomReport"
    SET "config" = COALESCE("config", '{}'::jsonb) || jsonb_build_object(${INSIGHT_EXPLANATION_KEY}::text, ${JSON.stringify(explanation)}::jsonb)
    WHERE "id" = ${reportId} AND "companyId" = ${companyId}
  `);
}
