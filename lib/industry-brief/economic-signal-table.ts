import type { IndustryBriefQuarterlyValue } from '@/lib/industry-brief/types';

export type EconomicSignalTableCell = { text: string; partial: boolean };

export type EconomicSignalTableRow = {
  title: string;
  unit: string;
  source: string;
  /** "Oct 2026", "Dec 5, 2026" or "Q3 2026", depending on how often the series reports. */
  latestReading: string;
  cells: Array<EconomicSignalTableCell | null>;
  /** Latest quarter against the same quarter a year earlier: percentage points for rates, percent change otherwise. */
  change: string;
};

export type EconomicSignalTable = {
  quarterLabels: string[];
  rows: EconomicSignalTableRow[];
  hasPartial: boolean;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseQuarter(key: string): { year: number; quarter: number } | null {
  const match = /^(\d{4})-Q([1-4])$/.exec(key);
  return match ? { year: Number(match[1]), quarter: Number(match[2]) } : null;
}

function shiftQuarter(key: string, offset: number): string {
  const parsed = parseQuarter(key);
  if (!parsed) return key;
  const index = parsed.year * 4 + (parsed.quarter - 1) + offset;
  return `${Math.floor(index / 4)}-Q${(index % 4) + 1}`;
}

function quarterLabel(key: string): string {
  const parsed = parseQuarter(key);
  return parsed ? `Q${parsed.quarter} '${String(parsed.year).slice(2)}` : key;
}

function formatValue(value: number, decimals: number | undefined): string {
  const places = decimals ?? (Math.abs(value) >= 1000 ? 0 : 2);
  return value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places });
}

function displayUnit(unit: string): string {
  if (unit === 'USD/hour') return 'Dollars per hour';
  return unit ? unit.charAt(0).toUpperCase() + unit.slice(1) : '';
}

/** Date-only `YYYY-MM-DD` readings are calendar dates, so they are formatted without a time zone shift. */
function latestReadingLabel(quarterly: IndustryBriefQuarterlyValue[]): string {
  const last = quarterly[quarterly.length - 1];
  if (!last) return '';
  const reportsQuarterly = quarterly.length > 1 && quarterly.slice(0, -1).every((quarter) => quarter.observations === 1);
  if (reportsQuarterly) return quarterLabel(last.quarter).replace(/'(\d\d)$/, '20$1');
  const [year, month, day] = last.through.split('-').map(Number);
  if (!year || !month) return last.through;
  return day && day !== 1 ? `${MONTHS[month - 1]} ${day}, ${year}` : `${MONTHS[month - 1]} ${year}`;
}

function changeLabel(quarterly: IndustryBriefQuarterlyValue[], unit: string, decimals: number | undefined): string {
  const latest = quarterly[quarterly.length - 1];
  const prior = latest ? quarterly.find((quarter) => quarter.quarter === shiftQuarter(latest.quarter, -4)) : undefined;
  if (!latest || !prior) return '—';
  const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '');
  if (/percent/i.test(unit)) {
    const points = latest.value - prior.value;
    return `${sign(points)}${formatValue(Math.abs(points), Math.max(1, decimals ?? 1))} pts`;
  }
  if (prior.value === 0) return '—';
  const percent = ((latest.value - prior.value) / Math.abs(prior.value)) * 100;
  return `${sign(percent)}${Math.abs(percent).toFixed(1)}%`;
}

/**
 * Lines up the Daily Industry Brief's FRED and BLS signals on the same quarter columns, ending at the most recent
 * quarter any signal reports. Returns null when the brief predates quarterly history.
 */
export function buildEconomicSignalTable(items: unknown[], quarterCount = 8, maxRows = 8): EconomicSignalTable | null {
  const signals = items
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}))
    .filter((item) => {
      const provider = String(item.provider || '').toLowerCase();
      return provider === 'fred' || provider === 'bls';
    })
    .slice(0, maxRows);
  const quarterlyOf = (item: Record<string, unknown>) =>
    Array.isArray(item.quarterly) ? (item.quarterly as IndustryBriefQuarterlyValue[]) : [];

  const latestQuarter = signals
    .map((item) => quarterlyOf(item).at(-1)?.quarter || '')
    .filter(Boolean)
    .sort()
    .at(-1);
  if (!latestQuarter) return null;
  const quarters = Array.from({ length: quarterCount }, (_, index) => shiftQuarter(latestQuarter, index - (quarterCount - 1)));

  let hasPartial = false;
  const rows = signals.map((item): EconomicSignalTableRow => {
    const quarterly = quarterlyOf(item);
    const unit = String(item.unit || '');
    const decimals = typeof item.decimals === 'number' ? item.decimals : undefined;
    const cells = quarters.map((key) => {
      const quarter = quarterly.find((entry) => entry.quarter === key);
      if (!quarter) return null;
      if (quarter.partial) hasPartial = true;
      return { text: formatValue(quarter.value, decimals), partial: quarter.partial };
    });
    return {
      title: String(item.title || item.category || 'Economic signal'),
      unit: displayUnit(unit),
      source: String(item.provider || ''),
      latestReading: latestReadingLabel(quarterly) || String(item.publishedAt || ''),
      cells,
      change: changeLabel(quarterly, unit, decimals),
    };
  });

  return { quarterLabels: quarters.map(quarterLabel), rows, hasPartial };
}
