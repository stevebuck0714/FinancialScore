import { formatMoney } from '@/lib/format/currency';
import type { EngineResult } from '../engine/types';
import type { VisualizationSpec } from '../spec/schema';

/** Facts use en-US separators so every number can be parsed back for verification. */
const FACT_LOCALE = 'en-US';
const MAX_MEASURES = 3;
const MAX_FACTS = 14;

export type MeasureFormat = 'currency' | 'unitCurrency' | 'percent' | 'number';

export type ExplainMeasure = { key: string; label: string; format: MeasureFormat };

type TrendPeriod = { label: string; values: Record<string, number> };

export type ExplainInput =
  | { kind: 'trend'; measures: ExplainMeasure[]; periods: TrendPeriod[] }
  | { kind: 'ranking'; measures: ExplainMeasure[]; dimensionLabel: string; items: Array<{ label: string; values: Record<string, number> }>; limitReached: boolean }
  | { kind: 'detail'; measures: ExplainMeasure[]; labelColumn: string | null; rows: Array<{ label: string | null; values: Record<string, number> }>; limitReached: boolean };

function toFormat(value: unknown): MeasureFormat {
  return value === 'currency' || value === 'unitCurrency' || value === 'percent' ? value : 'number';
}

function finite(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Reads the chart's own preview payload (after currency presentation), so the
 * facts use exactly the numbers the chart shows. Returns null for layouts we do not explain.
 */
export function buildExplainInput(
  spec: VisualizationSpec,
  result: EngineResult,
  payload: Record<string, any>,
  limitReached: boolean
): ExplainInput | null {
  const measures: ExplainMeasure[] = result.columns
    .filter((column) => column.role === 'measure')
    .slice(0, MAX_MEASURES)
    .map((column) => ({ key: column.key, label: column.label, format: toFormat(column.format) }));

  if (spec.mode === 'detail') {
    const numeric = result.columns.filter((column) => column.type === 'number' || column.type === 'currency' || column.type === 'percent').slice(0, MAX_MEASURES);
    const labelColumn = result.columns.find((column) => column.type === 'text') || null;
    const rows = (Array.isArray(payload.tableRows) ? payload.tableRows : []).map((row: any) => ({
      label: labelColumn && row?.[labelColumn.key] != null ? String(row[labelColumn.key]) : null,
      values: Object.fromEntries(numeric.map((column) => [column.key, finite(row?.values?.[column.key]) ?? 0])),
    }));
    return {
      kind: 'detail',
      measures: numeric.map((column) => ({ key: column.key, label: column.label, format: toFormat(column.format || (column.type === 'currency' ? 'currency' : column.type === 'percent' ? 'percent' : 'number')) })),
      labelColumn: labelColumn?.label || null,
      rows,
      limitReached,
    };
  }

  if (measures.length === 0) return null;
  const hasDimension = result.columns.some((column) => column.role === 'dimension');
  if (hasDimension && spec.mode === 'aggregate' && spec.timeGrain) return null;

  if (hasDimension) {
    const dimension = result.columns.find((column) => column.role === 'dimension')!;
    const items = (Array.isArray(payload.tableRows) ? payload.tableRows : []).map((row: any) => ({
      label: String(row?.name ?? 'Unassigned'),
      values: Object.fromEntries(measures.map((measure) => [measure.key, finite(row?.values?.[measure.key]) ?? 0])),
    }));
    return { kind: 'ranking', measures, dimensionLabel: dimension.label, items, limitReached };
  }

  const periods = (Array.isArray(payload.rows) ? payload.rows : []).map((row: any) => ({
    label: String(row?.month ?? ''),
    values: Object.fromEntries(measures.map((measure) => [measure.key, finite(row?.values?.[measure.key]) ?? 0])),
  }));
  return { kind: 'trend', measures, periods };
}

export function formatFactValue(value: number, format: MeasureFormat, currency: string): string {
  if (format === 'percent') return `${(value * 100).toFixed(1)}%`;
  if (format === 'currency') return formatMoney(value, { currency, locale: FACT_LOCALE, decimals: Math.abs(value) >= 100 ? 0 : 2 });
  if (format === 'unitCurrency') return formatMoney(value, { currency, locale: FACT_LOCALE, decimals: 2 });
  return value.toLocaleString(FACT_LOCALE, { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1 });
}

function formatChangePercent(from: number, to: number): string | null {
  if (from === 0) return null;
  const change = ((to - from) / Math.abs(from)) * 100;
  return `${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(1)}%`;
}

function formatPointChange(from: number, to: number): string {
  const points = (to - from) * 100;
  return `${points >= 0 ? 'up' : 'down'} ${Math.abs(points).toFixed(1)} percentage points`;
}

function share(part: number, total: number): string | null {
  if (total <= 0 || part < 0) return null;
  return `${((part / total) * 100).toFixed(1)}%`;
}

function trendFacts(input: Extract<ExplainInput, { kind: 'trend' }>, currency: string): string[] {
  const allPeriods = input.periods.filter((period) => period.label);
  if (allPeriods.length === 0) return [];
  const facts: string[] = [`The chart covers ${allPeriods.length} periods, from ${allPeriods[0].label} to ${allPeriods[allPeriods.length - 1].label}.`];
  const hasData = (period: TrendPeriod) => input.measures.some((measure) => (period.values[measure.key] ?? 0) !== 0);
  let lastWithData = allPeriods.length - 1;
  while (lastWithData >= 0 && !hasData(allPeriods[lastWithData])) lastWithData -= 1;
  if (lastWithData < 0) return [...facts, 'Every period in the chart shows zero.'];
  // Trailing empty periods are usually months not yet loaded; comparing against them reads as a false collapse.
  const emptyTail = allPeriods.slice(lastWithData + 1);
  if (emptyTail.length === 1) facts.push(`${emptyTail[0].label} shows no amounts yet.`);
  if (emptyTail.length > 1) facts.push(`${emptyTail[0].label} through ${emptyTail[emptyTail.length - 1].label} show no amounts yet.`);
  const periods = allPeriods.slice(0, lastWithData + 1);
  input.measures.forEach((measure) => {
    const fmt = (value: number) => formatFactValue(value, measure.format, currency);
    const values = periods.map((period) => period.values[measure.key] ?? 0);
    const first = values[0];
    const last = values[values.length - 1];
    if (measure.format === 'percent') {
      const average = values.reduce((sum, value) => sum + value, 0) / values.length;
      facts.push(`${measure.label} averaged ${fmt(average)} across these periods.`);
    } else {
      facts.push(`Total ${measure.label} across these periods was ${fmt(values.reduce((sum, value) => sum + value, 0))}.`);
    }
    facts.push(`${measure.label} was ${fmt(last)} in ${periods[periods.length - 1].label}.`);
    if (values.length >= 2) {
      const previous = values[values.length - 2];
      const change = measure.format === 'percent' ? formatPointChange(previous, last) : formatChangePercent(previous, last);
      if (change) facts.push(`${measure.label} in ${periods[periods.length - 1].label} was ${change} from ${fmt(previous)} in ${periods[periods.length - 2].label}.`);
      const overall = measure.format === 'percent' ? formatPointChange(first, last) : formatChangePercent(first, last);
      if (overall && values.length > 2) facts.push(`From ${periods[0].label} (${fmt(first)}) to ${periods[periods.length - 1].label}, ${measure.label} was ${overall}.`);
      const highIndex = values.indexOf(Math.max(...values));
      const lowIndex = values.indexOf(Math.min(...values));
      facts.push(`The highest ${measure.label} was ${fmt(values[highIndex])} in ${periods[highIndex].label}; the lowest was ${fmt(values[lowIndex])} in ${periods[lowIndex].label}.`);
    }
  });
  return facts;
}

function rankingFacts(input: Extract<ExplainInput, { kind: 'ranking' }>, currency: string): string[] {
  const items = input.items;
  if (items.length === 0) return [];
  const scope = input.limitReached ? `the ${items.length} ${input.dimensionLabel.toLowerCase()} values shown` : `all ${items.length} ${input.dimensionLabel.toLowerCase()} values`;
  const facts: string[] = [`The chart ranks ${scope}.`];
  input.measures.forEach((measure, index) => {
    const fmt = (value: number) => formatFactValue(value, measure.format, currency);
    const sorted = [...items].sort((a, b) => (b.values[measure.key] ?? 0) - (a.values[measure.key] ?? 0));
    const total = items.reduce((sum, item) => sum + (item.values[measure.key] ?? 0), 0);
    const top = sorted[0];
    const topValue = top.values[measure.key] ?? 0;
    if (measure.format !== 'percent') facts.push(`Total ${measure.label} across ${scope} was ${fmt(total)}.`);
    const topShare = measure.format === 'percent' ? null : share(topValue, total);
    facts.push(`${top.label} had the highest ${measure.label} at ${fmt(topValue)}${topShare ? `, ${topShare} of that total` : ''}.`);
    if (index > 0) return;
    if (sorted.length >= 2) {
      const second = sorted[1];
      facts.push(`${second.label} was second at ${fmt(second.values[measure.key] ?? 0)}.`);
    }
    if (sorted.length >= 4 && measure.format !== 'percent') {
      const topThree = sorted.slice(0, 3).reduce((sum, item) => sum + (item.values[measure.key] ?? 0), 0);
      const topThreeShare = share(topThree, total);
      if (topThreeShare) facts.push(`The top 3 together were ${fmt(topThree)}, ${topThreeShare} of the total shown.`);
    }
    if (sorted.length >= 3) {
      const bottom = sorted[sorted.length - 1];
      facts.push(`${bottom.label} had the lowest ${measure.label} shown at ${fmt(bottom.values[measure.key] ?? 0)}.`);
    }
  });
  return facts;
}

function detailFacts(input: Extract<ExplainInput, { kind: 'detail' }>, currency: string): string[] {
  const rows = input.rows;
  const facts: string[] = [input.limitReached ? `The table shows the first ${rows.length} rows.` : `The table has ${rows.length} rows.`];
  if (rows.length === 0) return facts;
  input.measures.forEach((measure, index) => {
    const fmt = (value: number) => formatFactValue(value, measure.format, currency);
    const values = rows.map((row) => row.values[measure.key] ?? 0);
    if (measure.format !== 'percent') facts.push(`${measure.label} totals ${fmt(values.reduce((sum, value) => sum + value, 0))} across the rows shown.`);
    if (index === 0 && input.labelColumn) {
      const maxIndex = values.indexOf(Math.max(...values));
      const label = rows[maxIndex].label;
      if (label) facts.push(`The largest ${measure.label} is ${fmt(values[maxIndex])} (${input.labelColumn}: ${label}).`);
    }
  });
  return facts;
}

/** Plain-language facts with every number pre-computed and pre-formatted. */
export function computeFacts(input: ExplainInput, currency: string): string[] {
  const facts = input.kind === 'trend'
    ? trendFacts(input, currency)
    : input.kind === 'ranking'
      ? rankingFacts(input, currency)
      : detailFacts(input, currency);
  return facts.slice(0, MAX_FACTS);
}

/** The explanation used when AI is unavailable or its numbers do not check out. */
export function deterministicSummary(facts: string[]): string {
  return facts.slice(0, 4).join(' ');
}
