import { formatEstDate } from '@/lib/time/eastern';

export type VendorConcentrationPreset = 'last3' | 'last6' | 'last12' | 'ytd' | 'lastYear' | 'custom';
export type VendorConcentrationBasis = 'payments' | 'purchases';

export const VENDOR_CONCENTRATION_PRESETS: Array<{ value: VendorConcentrationPreset; label: string }> = [
  { value: 'last3', label: 'Last 3 months' },
  { value: 'last6', label: 'Last 6 months' },
  { value: 'last12', label: 'Last 12 months' },
  { value: 'ytd', label: 'Year to date' },
  { value: 'lastYear', label: 'Last calendar year' },
  { value: 'custom', label: 'Custom' },
];

export type VendorConcentrationRow = {
  vendorName: string;
  amount: number;
  sharePct: number;
  cumulativeSharePct: number;
};

export type VendorConcentrationPayload = {
  basis: VendorConcentrationBasis;
  availableBases: VendorConcentrationBasis[];
  startMonth: string;
  endMonth: string;
  endIsMonthToDate: boolean;
  earliestDataMonth: string | null;
  summary: {
    total: number;
    vendorCount: number;
    topVendorSharePct: number;
    top5SharePct: number;
    top10SharePct: number;
    herfindahlIndex: number;
  };
  rows: VendorConcentrationRow[];
  otherVendors: { vendorCount: number; amount: number; sharePct: number } | null;
};

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonthKey(value: unknown): value is string {
  return typeof value === 'string' && MONTH_PATTERN.test(value);
}

export function addMonths(monthKey: string, offset: number): string {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

export function currentEstMonthKey(): string {
  return formatEstDate(new Date()).slice(0, 7);
}

/** Month range (inclusive) for a preset; "last N months" are complete months ending last month. */
export function resolveVendorConcentrationRange(
  preset: VendorConcentrationPreset,
  custom?: { startMonth?: string | null; endMonth?: string | null }
): { startMonth: string; endMonth: string } {
  const current = currentEstMonthKey();
  const lastComplete = addMonths(current, -1);
  switch (preset) {
    case 'last3':
      return { startMonth: addMonths(lastComplete, -2), endMonth: lastComplete };
    case 'last12':
      return { startMonth: addMonths(lastComplete, -11), endMonth: lastComplete };
    case 'ytd':
      return { startMonth: `${current.slice(0, 4)}-01`, endMonth: current };
    case 'lastYear': {
      const year = Number(current.slice(0, 4)) - 1;
      return { startMonth: `${year}-01`, endMonth: `${year}-12` };
    }
    case 'custom': {
      const start = isMonthKey(custom?.startMonth) ? custom!.startMonth! : addMonths(lastComplete, -5);
      const end = isMonthKey(custom?.endMonth) ? custom!.endMonth! : lastComplete;
      return start <= end ? { startMonth: start, endMonth: end } : { startMonth: end, endMonth: start };
    }
    case 'last6':
    default:
      return { startMonth: addMonths(lastComplete, -5), endMonth: lastComplete };
  }
}

export function formatMonthKey(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month - 1, 1)));
}

/** Vendors with a net amount at or below zero are excluded from shares. */
export function buildVendorConcentration(amountByVendor: Map<string, number>): Pick<
  VendorConcentrationPayload,
  'summary' | 'rows' | 'otherVendors'
> {
  const vendors = [...amountByVendor.entries()]
    .map(([vendorName, amount]) => ({ vendorName, amount }))
    .filter((row) => row.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const total = vendors.reduce((sum, row) => sum + row.amount, 0);
  const shareOf = (amount: number) => (total ? (amount / total) * 100 : 0);
  const shareOfTop = (count: number) => shareOf(vendors.slice(0, count).reduce((sum, row) => sum + row.amount, 0));
  let cumulative = 0;
  const rows = vendors.slice(0, 10).map((row) => {
    cumulative += row.amount;
    return {
      vendorName: row.vendorName,
      amount: row.amount,
      sharePct: shareOf(row.amount),
      cumulativeSharePct: shareOf(cumulative),
    };
  });
  const others = vendors.slice(10);
  const otherAmount = others.reduce((sum, row) => sum + row.amount, 0);
  return {
    summary: {
      total,
      vendorCount: vendors.length,
      topVendorSharePct: shareOfTop(1),
      top5SharePct: shareOfTop(5),
      top10SharePct: shareOfTop(10),
      herfindahlIndex: vendors.reduce((sum, row) => sum + shareOf(row.amount) ** 2, 0),
    },
    rows,
    otherVendors: others.length ? { vendorCount: others.length, amount: otherAmount, sharePct: shareOf(otherAmount) } : null,
  };
}
