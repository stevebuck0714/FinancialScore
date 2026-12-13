import { REVENUE_STATUS_LABELS, type RevenueReconciliationStatus } from '@/lib/cash-proof/revenue-reconciliation';
import { EXPENSE_ADJUSTMENT_CATEGORIES, type ExpenseAdjustmentCategory } from '@/lib/cash-proof/expense-reconciliation';
import { TAX_RETURN_BASIS_LABELS, TAX_RETURN_FORMS } from '@/lib/cash-proof/tax-return';
import { TRANSACTION_EXCEPTION_TYPES } from '@/lib/cash-proof/transaction-match';
import type { CashProofState } from '@/lib/cash-proof/service';
import { DISCLOSURE_ITEMS, normalizeDisclosureValue, type DisclosureValue } from '@/lib/company/disclosures';
import { SDE_BUCKETS, SDE_BUCKET_SHORT_LABELS, SDE_LINE_ITEMS, type SdeBucket } from '@/lib/sde/adjustment-line-items';
import type { QoeSummaryBucket, QoeSummaryLine } from '@/lib/sde/qoe-adjustment-summary';
import { balanceSheetSummary, type BalanceSheetStatus, type buildBalanceSheetQuality } from '@/lib/sde/balance-sheet-quality';
import type { SdeSectorBenchmarks } from '@/lib/sde-sector-benchmarks';
import type { SdeValuationPreviewModel } from '@/lib/sde-valuation-preview-model';
import { parseBusinessOverviewNarrative, type BusinessOverviewNarrativeSegment } from '@/lib/business-overview/narrative';

export const SBA_QOE_REPORT_TITLE = 'SBA QoE Report';
export const SBA_POLICY_REFERENCE = 'SBA SOP 50 10 8.1 with Technical Updates, Appendix 15';

export type SbaTableRow = { cells: string[]; tone?: 'subtotal' | 'total' };
export type SbaTable = {
  id: string;
  title: string;
  columns: string[];
  /** Right-aligned (amount) column indexes. */
  numeric: number[];
  /** Text columns that must stay on one line. Numeric columns never wrap. */
  nowrap?: number[];
  /** Starts the table on a new page in print and Word. */
  newPage?: boolean;
  /** The title labels the table's checkbox only; the section heading already names it. */
  hideTitle?: boolean;
  rows: SbaTableRow[];
};
/** One paragraph of a section's discussion, shown below its tables. */
export type SbaParagraph = { heading: string; text: string };
/** `findings` is a bulleted summary shown above the paragraphs. */
export type SbaDiscussion = { title: string; findings?: string[]; paragraphs: SbaParagraph[] };
/** Stored narrative text, shown above a section's tables. */
export type SbaNarrative = { heading: string; segments: BusinessOverviewNarrativeSegment[] };
export type SbaFigureFormat = 'money' | 'percent' | 'days' | 'ratio';
export type SbaFigureSeries = {
  key: string;
  label: string;
  type: 'bar' | 'line';
  color: string;
  axis: 'left' | 'right';
  /** Bars sharing a stack id are stacked. */
  stack?: string;
  /** Layout-only series (the invisible base of a waterfall). */
  hidden?: boolean;
};
export type SbaFigure = {
  id: string;
  title: string;
  /** Half-width figures sit two to a row. */
  half?: boolean;
  points: Array<Record<string, string | number | null>>;
  series: SbaFigureSeries[];
  leftFormat: SbaFigureFormat;
  rightFormat?: SbaFigureFormat;
};
export type SbaSection = {
  id: string;
  title: string;
  /** Text shown above the tables. Sections without tables show only this. */
  narrative?: SbaNarrative[];
  tables: SbaTable[];
  /** Charts shown after the tables; numbered Figure 1, 2, … across the report. */
  figures?: SbaFigure[];
  discussion?: SbaDiscussion;
  /** Shows each table with its own figures and discussion, in this order, instead of all tables then all figures. */
  groups?: SbaGroup[];
};
export type SbaGroup = { tableId: string; figureIds: string[]; discussion?: SbaDiscussion };
/** Same fields as the existing QoE Report cover, so both reports open the same way. */
export type SbaQoeCover = {
  reportDate: string;
  preparedFor: string;
  subjectBusiness: string;
  proposedBorrower: string;
  engagementLetterDate: string;
  sbaLoanNumber: string;
  sellerDocumentsReceived: string;
  periodsUnderReview: string;
  transactionType: string;
  businessPurchasePrice: string;
  preparedUnder: string;
  modulesEngaged: string;
  engagementPartner: string;
};

/** Transmittal letter content. Earnings figures are the Table 3 TTM amounts, preformatted. */
export type SbaTransmittalLetter = {
  date: string;
  addressee: string;
  addressLines: string[];
  attention: string | null;
  subject: string;
  sbaLoanNumber: string | null;
  engagementLetterDate: string | null;
  reviewPeriod: string;
  transaction: string | null;
  proposedBorrower: string | null;
  businessPurchasePrice: string | null;
  preparedUnder: string | null;
  policyReference: string;
  ttm: { label: string; ebitda: string; adjustments: string; normalized: string } | null;
  /** The earnings-at-a-glance table, cited after the TTM figures. */
  earningsTable: string;
  cashProof: { status: 'DRAFT' | 'SAMPLED' | 'LOCKED'; lockedAt: string | null } | null;
  openItems: string[];
  signer: string;
};

export type SbaQoeReport = {
  reportDate: string;
  companyName: string;
  cover: SbaQoeCover;
  /** Shown with the cover details, after the table of contents, rather than in a numbered section. */
  disclosures: SbaTable;
  letter: SbaTransmittalLetter;
  periods: Array<{ key: string; label: string }>;
  sections: SbaSection[];
};

export type SbaPeriod = { key: string; label: string; kind: 'FY' | 'TTM' | 'YTD'; months: string[] };

export type SbaBookMonth = {
  revenue: number;
  cogs: number;
  /** Operating expenses including interest and depreciation/amortization, excluding income taxes. */
  expense: number;
  payroll: number;
  rent: number;
  interest: number;
  depreciationAmortization: number;
  incomeTaxes: number;
  inventory: number;
  receivables: number;
  payables: number;
  cash: number;
  currentAssets: number;
  totalAssets: number;
  currentLiabilities: number;
  /** Lines of credit plus long-term debt. */
  debt: number;
  totalLiabilities: number;
  equity: number;
};

export type SbaCompetitor = {
  name: string;
  naics: string;
  location: string;
  type: string;
  revenue: string;
  employees: string;
  years: string;
  threat: string;
};

/** Company research saved on the Business Overview page. Text is markdown-stripped. */
export type SbaMarketContext = { background: string; marketPosition: string; competitors: SbaCompetitor[] };

/** Quality page results for the 36 months ending at the TTM end, on the same rules as those pages. */
export type SbaQualityInput = {
  benchmarks: SdeSectorBenchmarks;
  revenue: SdeValuationPreviewModel['revenueQualityInsights'];
  customer: SdeValuationPreviewModel['customerQualityInsights'];
  workingCapital: SdeValuationPreviewModel['workingCapitalInsights'];
  workingCapitalLatest: { dso: number; dio: number; dpo: number } | null;
  workingCapitalSeries: SdeValuationPreviewModel['workingCapitalSeries'];
  cashFlow: SdeValuationPreviewModel['cashFlowQualityInsights'];
  cashFlowSeries: SdeValuationPreviewModel['cashFlowQualitySeries'];
  balanceSheet: ReturnType<typeof buildBalanceSheetQuality>;
};

/** Earnings bridge and adjustments for one period, on the same rules as the Quality of Earnings page. */
export type SbaPeriodEarnings = {
  netIncome: number;
  interest: number;
  incomeTaxes: number;
  depreciationAmortization: number;
  ebitda: number;
  adjustments: QoeSummaryBucket[];
};

export type SbaDocumentRequirement = {
  category: string;
  requirement: string;
  required: boolean;
  status: string;
};

export type SbaTrackerInput = {
  engagementType: string | null;
  preparedFor: string | null;
  proposedBorrower: string | null;
  transactionType: string | null;
  businessPurchasePrice: string | null;
  preparedUnder: string | null;
  reviewPeriodStart: string | null;
  reviewPeriodEnd: string | null;
  engagementLetterDate: string | null;
  reportDueDate: string | null;
  sbaLoanNumber: string | null;
  sellerDocumentsComplete: boolean;
  modulesEngaged: string | null;
  engagementPartner: string | null;
  teamLeadName: string | null;
  accountManagerName: string | null;
  corelyticsAccountant: string | null;
  loanOfficerName: string | null;
  buyerOrBrokerName: string | null;
  lenderName: string | null;
  lenderAddress: string | null;
  lenderAddressLines: string[];
  documentRequirements: SbaDocumentRequirement[];
};

export type SbaQoeReportInput = {
  /** Eastern calendar date, YYYY-MM-DD. */
  reportDate: string;
  company: { name: string; address: string | null; accountingSystem: string | null };
  tracker: SbaTrackerInput | null;
  /** Company Disclosures answers from the company profile, keyed as in DISCLOSURE_ITEMS. */
  disclosures: Record<string, DisclosureValue>;
  /** Report columns: prior fiscal year, latest fiscal year, TTM. */
  periods: SbaPeriod[];
  /** Current fiscal year to date, shown only in the historical exhibit. */
  ytd: SbaPeriod | null;
  bookMonths: Record<string, SbaBookMonth>;
  earnings: Record<string, SbaPeriodEarnings | null>;
  cashProof: CashProofState;
  marketContext: SbaMarketContext | null;
  quality: SbaQualityInput | null;
  /** Industry benchmark five-year values keyed by metric name (e.g. "Current Ratio", "Days' Inventory"). */
  industryBenchmarks: Record<string, number>;
};

const OPEN = 'Open';
const NONE = '—';
const MONTH_ABBR = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (values: number[]) => round2(values.reduce((s, v) => s + v, 0));

export function shiftYearMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const monthsEnding = (endMonth: string, count: number) =>
  Array.from({ length: count }, (_, i) => shiftYearMonth(endMonth, i - count + 1));

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_ABBR[m - 1]} ${y}`;
}

/** Consecutive months collapse to ranges: "Jan. 2024 – Oct. 2024, Dec. 2024". */
function monthListLabel(months: string[]): string {
  const sorted = [...months].sort();
  const runs: string[][] = [];
  for (const month of sorted) {
    const run = runs[runs.length - 1];
    if (run && shiftYearMonth(run[run.length - 1], 1) === month) run.push(month);
    else runs.push([month]);
  }
  return runs
    .map((run) => (run.length === 1 ? monthLabel(run[0]) : `${monthLabel(run[0])} – ${monthLabel(run[run.length - 1])}`))
    .join(', ');
}

export function money(value: number): string {
  const rounded = round2(value);
  const text = `$${Math.abs(rounded).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return rounded < 0 ? `−${text}` : text;
}

const signedMoney = (value: number) => (round2(value) > 0 ? `+${money(value)}` : money(value));
const pct = (value: number | null, digits = 1) =>
  value === null || !Number.isFinite(value) ? NONE : `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}%`;
const ratio = (part: number, whole: number) => (whole !== 0 ? (part / Math.abs(whole)) * 100 : null);
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const joinIssues = (source: string, issues: Array<string | null | false | undefined>) => {
  const found = issues.filter(Boolean) as string[];
  return found.length ? found.join(' ') : source;
};

/**
 * Report columns: the two most recent fiscal years ending on or before `ttmEndMonth`, then the twelve months
 * ending `ttmEndMonth`. A current-year-to-date period is added for the historical exhibit when the TTM does
 * not end on a fiscal year end.
 */
export function sbaReportPeriods(ttmEndMonth: string, fiscalYearEndMonth: number): { columns: SbaPeriod[]; ytd: SbaPeriod | null } {
  const [ttmYear, ttmMonth] = ttmEndMonth.split('-').map(Number);
  const latestFyYear = ttmMonth >= fiscalYearEndMonth ? ttmYear : ttmYear - 1;
  const fyEnd = (year: number) => `${year}-${String(fiscalYearEndMonth).padStart(2, '0')}`;
  const fy = (year: number): SbaPeriod => ({ key: `FY${year}`, label: `FY${year}`, kind: 'FY', months: monthsEnding(fyEnd(year), 12) });
  const ttm: SbaPeriod = { key: 'TTM', label: `TTM ${monthLabel(ttmEndMonth)}`, kind: 'TTM', months: monthsEnding(ttmEndMonth, 12) };
  const ytdMonths: string[] = [];
  for (let cursor = shiftYearMonth(fyEnd(latestFyYear), 1); cursor <= ttmEndMonth; cursor = shiftYearMonth(cursor, 1)) ytdMonths.push(cursor);
  const ytd: SbaPeriod | null = ytdMonths.length
    ? {
        key: `FY${latestFyYear + 1}-YTD`,
        label: `${monthLabel(ytdMonths[0])} – ${monthLabel(ttmEndMonth)}`,
        kind: 'YTD',
        months: ytdMonths,
      }
    : null;
  return { columns: [fy(latestFyYear - 1), fy(latestFyYear), ttm], ytd };
}

// ---------- Books ----------

type BookTotals = {
  covered: string[];
  missing: string[];
  complete: boolean;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expense: number;
  operatingExpense: number;
  payroll: number;
  rent: number;
  interest: number;
  depreciationAmortization: number;
  pretax: number;
  ebitda: number;
};

const isActiveMonth = (row: SbaBookMonth | undefined) => Boolean(row && (row.revenue || row.cogs || row.expense));

function bookTotals(period: SbaPeriod, bookMonths: Record<string, SbaBookMonth>): BookTotals {
  const covered = period.months.filter((m) => isActiveMonth(bookMonths[m]));
  const rows = covered.map((m) => bookMonths[m]);
  const field = (key: keyof SbaBookMonth) => sum(rows.map((r) => r[key]));
  const revenue = field('revenue');
  const cogs = field('cogs');
  const expense = field('expense');
  const interest = field('interest');
  const depreciationAmortization = field('depreciationAmortization');
  const pretax = round2(revenue - cogs - expense);
  return {
    covered,
    missing: period.months.filter((m) => !covered.includes(m)),
    complete: covered.length === period.months.length,
    revenue,
    cogs,
    grossProfit: round2(revenue - cogs),
    expense,
    operatingExpense: round2(expense - interest - depreciationAmortization),
    payroll: field('payroll'),
    rent: field('rent'),
    interest,
    depreciationAmortization,
    pretax,
    ebitda: round2(pretax + interest + depreciationAmortization),
  };
}

const bookIssue = (period: SbaPeriod, books: BookTotals) =>
  books.complete
    ? null
    : books.covered.length === 0
      ? `${period.label}: the books have no activity for the period.`
      : `${period.label}: the books cover ${books.covered.length} of ${period.months.length} months; ${monthListLabel(books.missing)} ${books.missing.length === 1 ? 'has' : 'have'} no activity.`;

// ---------- Cash Proof roll-ups ----------

type RevenueRoll = {
  bankDeposits: number;
  missingDeposits: number;
  entries: number;
  expectedEntries: number;
  transfers: number;
  salesTax: number;
  otherNonRevenue: number;
  addBacks: number;
  customerReceipts: number;
  basisChange: number | null;
  impliedRevenue: number | null;
  reportedRevenue: number | null;
  difference: number | null;
  variancePct: number | null;
  status: RevenueReconciliationStatus;
};

type ExpenseRoll = {
  missingDeposits: number;
  disbursements: number | null;
  nonOperating: number;
  addBacks: number;
  operatingDisbursements: number | null;
  workingCapitalChange: number | null;
  impliedCosts: number | null;
  reportedCosts: number | null;
  difference: number | null;
  variancePct: number | null;
  status: RevenueReconciliationStatus;
  byCategory: Partial<Record<ExpenseAdjustmentCategory, number>>;
};

type Unavailable = { unavailable: string };
const isUnavailable = (value: unknown): value is Unavailable => Boolean(value && typeof value === 'object' && 'unavailable' in value);

function cashProofCoverage(cp: CashProofState, months: string[]): Unavailable | null {
  if (!cp.engagement || !cp.revenueReconciliation || !cp.expenseReconciliation) return { unavailable: 'No Cash Proof has been started.' };
  if (months.every((m) => m in cp.revenueReconciliation!.months)) return null;
  return {
    unavailable: `The Cash Proof review period (${monthLabel(cp.engagement.periodStartMonth)} – ${monthLabel(cp.engagement.periodEndMonth)}) does not cover the period.`,
  };
}

function statusFor(missing: number, difference: number | null, variancePct: number | null, tolerancePct: number, note: string | null): RevenueReconciliationStatus {
  if (missing > 0) return 'INCOMPLETE';
  if (difference === null) return note ? 'EXPLAINED' : 'INCOMPLETE';
  if (variancePct !== null && Math.abs(variancePct) <= tolerancePct) return 'RECONCILED';
  if (variancePct === null && difference === 0) return 'RECONCILED';
  return note ? 'EXPLAINED' : 'VARIANCE';
}

const nullableSum = (values: Array<number | null>) => (values.some((v) => v === null) ? null : sum(values as number[]));

/** Book amounts only count for a period the books fully cover, so a partial year never shows a variance. */
function revenueRoll(cp: CashProofState, period: SbaPeriod, booksComplete: boolean): RevenueRoll | Unavailable {
  const coverage = cashProofCoverage(cp, period.months);
  if (coverage) return coverage;
  const recon = cp.revenueReconciliation!;
  const lines = period.months.map((m) => recon.months[m]);
  const category = (key: string) => sum(lines.map((l) => Number((l.byCategory as Record<string, number>)[key]) || 0));
  const included = cp.accounts.filter((a) => a.included);
  const entries = period.months.reduce((count, m) => count + included.filter((a) => a.deposits[m]).length, 0);
  const transfers = category('TRANSFER_IN');
  const salesTax = category('SALES_TAX');
  const nonRevenue = sum(lines.map((l) => l.nonRevenueDeposits));
  const customerReceipts = sum(lines.map((l) => l.adjustedDeposits));
  const changes = lines.map((l) =>
    l.receivablesChange === null || l.contractAssetsChange === null || l.contractLiabilitiesChange === null
      ? null
      : l.receivablesChange + l.contractAssetsChange - l.contractLiabilitiesChange,
  );
  const basisChange = nullableSum(changes);
  const impliedRevenue = basisChange === null ? null : round2(customerReceipts + basisChange);
  const reportedRevenue = booksComplete ? nullableSum(lines.map((l) => l.reportedRevenue)) : null;
  const difference = impliedRevenue === null || reportedRevenue === null ? null : round2(reportedRevenue - impliedRevenue);
  const variancePct = difference === null || reportedRevenue === null ? null : ratio(difference, reportedRevenue);
  const missingDeposits = lines.reduce((s, l) => s + l.missingDeposits, 0);
  const note = recon.periods.find((p) => p.key === period.key)?.note ?? null;
  return {
    bankDeposits: sum(lines.map((l) => l.bankDeposits)),
    missingDeposits,
    entries,
    expectedEntries: included.length * period.months.length,
    transfers,
    salesTax,
    otherNonRevenue: round2(nonRevenue - transfers - salesTax),
    addBacks: sum(lines.map((l) => l.addBacks)),
    customerReceipts,
    basisChange,
    impliedRevenue,
    reportedRevenue,
    difference,
    variancePct,
    status: statusFor(missingDeposits, difference, variancePct, recon.tolerancePct, note),
  };
}

function expenseRoll(cp: CashProofState, period: SbaPeriod, booksComplete: boolean): ExpenseRoll | Unavailable {
  const coverage = cashProofCoverage(cp, period.months);
  if (coverage) return coverage;
  const recon = cp.expenseReconciliation!;
  const lines = period.months.map((m) => recon.months[m]);
  const workingCapital = lines.map((l) => (l.payablesChange === null || l.inventoryChange === null ? null : l.payablesChange - l.inventoryChange));
  const disbursements = nullableSum(lines.map((l) => l.disbursements));
  const operatingDisbursements = nullableSum(lines.map((l) => l.operatingDisbursements));
  const workingCapitalChange = nullableSum(workingCapital);
  const impliedCosts = operatingDisbursements === null || workingCapitalChange === null ? null : round2(operatingDisbursements + workingCapitalChange);
  const reportedCosts = booksComplete ? nullableSum(lines.map((l) => l.reportedCosts)) : null;
  const difference = impliedCosts === null || reportedCosts === null ? null : round2(reportedCosts - impliedCosts);
  const variancePct = difference === null || reportedCosts === null ? null : ratio(difference, reportedCosts);
  const byCategory: ExpenseRoll['byCategory'] = {};
  for (const line of lines) {
    for (const [key, value] of Object.entries(line.byCategory) as Array<[ExpenseAdjustmentCategory, number]>) {
      byCategory[key] = round2((byCategory[key] || 0) + value);
    }
  }
  const missing = lines.reduce((s, l) => s + l.missingDeposits, 0);
  const note = recon.periods.find((p) => p.key === period.key)?.note ?? null;
  return {
    missingDeposits: missing,
    disbursements,
    nonOperating: sum(lines.map((l) => l.nonOperating)),
    addBacks: sum(lines.map((l) => l.addBacks)),
    operatingDisbursements,
    workingCapitalChange,
    impliedCosts,
    reportedCosts,
    difference,
    variancePct,
    status: statusFor(missing, difference, variancePct, recon.tolerancePct, note),
    byCategory,
  };
}

const differenceText = (difference: number | null, variancePct: number | null) =>
  difference === null ? OPEN : `${money(difference)} / ${pct(variancePct)}`;

function revenueIssue(period: SbaPeriod, roll: RevenueRoll | Unavailable): string | null {
  if (isUnavailable(roll)) return `${period.label}: ${roll.unavailable}`;
  if (roll.missingDeposits > 0) return `${period.label}: ${roll.missingDeposits} account-month${roll.missingDeposits === 1 ? ' has' : 's have'} no statement deposits entered.`;
  if (roll.basisChange === null) return `${period.label}: receivables or deferred revenue balances are missing for a month.`;
  if (roll.reportedRevenue === null) return `${period.label}: book revenue is incomplete.`;
  return null;
}

function expenseIssue(period: SbaPeriod, roll: ExpenseRoll | Unavailable): string | null {
  if (isUnavailable(roll)) return `${period.label}: ${roll.unavailable}`;
  if (roll.missingDeposits > 0) return `${period.label}: ${roll.missingDeposits} account-month${roll.missingDeposits === 1 ? ' has' : 's have'} no statement deposits entered.`;
  if (roll.disbursements === null) return `${period.label}: book cash balances of the tested accounts are missing for a month.`;
  if (roll.workingCapitalChange === null) return `${period.label}: payables or inventory balances are missing for a month.`;
  if (roll.reportedCosts === null) return `${period.label}: book expenses are incomplete.`;
  return null;
}

// ---------- Adjustments ----------

type RegisterLine = {
  id: string;
  bucket: SdeBucket;
  key: string;
  label: string;
  /** Signed EBITDA effect per period key; null when the period's books are incomplete. */
  amounts: Record<string, number>;
  lines: Record<string, QoeSummaryLine | undefined>;
};

const lineEffect = (line: QoeSummaryLine) => round2(line.effect === 'add' ? line.total : -line.total);

function registerLabel(bucket: SdeBucket, key: string): string {
  const item = SDE_LINE_ITEMS[bucket].find((l) => l.key === key);
  if (!item) return key;
  return item.label === 'Other' ? `${SDE_BUCKET_SHORT_LABELS[bucket]} – other` : capitalize(item.label);
}

function buildRegister(periods: SbaPeriod[], earnings: Record<string, SbaPeriodEarnings | null>): RegisterLine[] {
  const found = new Map<string, Record<string, QoeSummaryLine>>();
  for (const period of periods) {
    for (const bucket of earnings[period.key]?.adjustments || []) {
      for (const line of bucket.lines) {
        const id = `${bucket.bucket}:${line.key}`;
        if (!found.has(id)) found.set(id, {});
        found.get(id)![period.key] = line;
      }
    }
  }
  if (!found.has('OWNER_COMP:marketReplacementSalary')) found.set('OWNER_COMP:marketReplacementSalary', {});
  const register: RegisterLine[] = [];
  for (const bucket of SDE_BUCKETS) {
    for (const item of SDE_LINE_ITEMS[bucket]) {
      const byPeriod = found.get(`${bucket}:${item.key}`);
      if (!byPeriod) continue;
      register.push({
        id: `C-${String(register.length + 1).padStart(2, '0')}`,
        bucket,
        key: item.key,
        label: registerLabel(bucket, item.key),
        amounts: Object.fromEntries(periods.map((p) => [p.key, byPeriod[p.key] ? lineEffect(byPeriod[p.key]) : 0])),
        lines: byPeriod,
      });
    }
  }
  return register;
}

const lineSupported = (line: QoeSummaryLine | undefined) =>
  !line || ((line.accounts.length > 0 || line.other) && line.accounts.every((a) => a.note?.trim()) && (!line.other || Boolean(line.other.note)));

function registerEvidence(entry: RegisterLine, periods: SbaPeriod[]): string {
  const parts: string[] = [];
  const accounts = new Map<string, string>();
  for (const period of periods) {
    const line = entry.lines[period.key];
    if (!line) continue;
    for (const account of line.accounts) {
      const name = [account.accountCode, account.accountName].filter(Boolean).join(' ');
      const share = account.ownerMode === 'AMOUNT' ? 'fixed amount' : `${Math.round(account.ownerPercent)}%`;
      accounts.set(name, `${name} (${share})${account.note ? `: ${account.note}` : ''}`);
    }
  }
  if (accounts.size) parts.push(`Accounts: ${[...accounts.values()].join('; ')}.`);
  const other = periods.map((p) => entry.lines[p.key]?.other).find(Boolean);
  if (other) {
    const placed = other.month ? ` posted to ${monthLabel(other.month)}` : '';
    parts.push(
      other.source === 'manual'
        ? `Manual entry${placed}${other.note ? `: ${other.note}` : ' with no supporting note'}.`
        : 'Found from account names, with no supporting note.',
    );
  }
  if (parts.length === 0) return 'No adjustment entered.';
  return parts.join(' ');
}

function registerIsPending(entry: RegisterLine, periods: SbaPeriod[]) {
  return periods.some((p) => Math.abs(entry.amounts[p.key]) >= 0.5 && !lineSupported(entry.lines[p.key]));
}

/** Periods the books fully cover; adjustments in any other period are not reported. */
function reportablePeriods(periods: SbaPeriod[], books: Record<string, BookTotals>) {
  return periods.filter((p) => books[p.key].complete);
}

// ---------- Report ----------

const BUCKET_NOUNS: Record<SdeBucket, string> = {
  OWNER_COMP: 'owner compensation',
  PERSONAL: 'personal or discretionary expenses',
  NON_RECURRING: 'non-recurring expenses',
  ONE_TIME_REVENUE: 'one-time revenue',
};

type AdjustmentCopy = { what: string; why: string; prompt: string };

const BUCKET_COPY: Record<SdeBucket, AdjustmentCopy> = {
  OWNER_COMP: {
    what: 'owner compensation',
    why: 'Owner compensation is restated to what a buyer would pay for the role, so earnings reflect the cost of running the business under new ownership.',
    prompt: "Describe the owner's role and the basis for the market compensation used.",
  },
  PERSONAL: {
    what: 'personal or discretionary expenses paid by the Company',
    why: 'These expenses benefit the current owner rather than the business and would not continue under new ownership.',
    prompt: 'Describe the expense and confirm with management that it is personal to the owner.',
  },
  NON_RECURRING: {
    what: 'non-recurring expenses',
    why: 'The expense is not expected to recur in the foreseeable future.',
    prompt: 'Describe the expense, its timing and why it is not expected to recur.',
  },
  ONE_TIME_REVENUE: {
    what: 'one-time income',
    why: 'The income is not expected to recur and is not part of ongoing operations.',
    prompt: 'Describe the source of the income and why it is not expected to recur.',
  },
};

const ADJUSTMENT_COPY: Record<string, AdjustmentCopy> = {
  ownerSalary: {
    what: "the owner's recorded salary",
    why: "The recorded salary is replaced by the market cost of the owner's role, so it is removed to avoid counting the role twice.",
    prompt: "State the owner's recorded salary, payroll taxes and benefits by year.",
  },
  ownersDraw: {
    what: 'owner draws recorded as expenses',
    why: 'Draws are distributions of profit to the owner, not a cost of operating the business.',
    prompt: 'Identify the accounts where draws were recorded and confirm they were not wages for services.',
  },
  marketReplacementSalary: {
    what: 'the market cost of a manager to replace the owner',
    why: "A buyer would need to pay a manager to perform the owner's duties, so the market salary and related payroll costs are deducted from earnings.",
    prompt: 'Cite the salary survey or data source and the position used for the market rate.',
  },
  familyPayroll: {
    what: 'compensation paid to family members',
    why: 'The family members either do not work in the business or are paid above market for their roles, and their duties would be absorbed by existing staff or replaced at market cost.',
    prompt: 'Name each family member, their role and hours, and how their duties will be covered.',
  },
  personalTravel: {
    what: 'personal travel paid by the Company',
    why: 'The travel was for the personal benefit of the owner and would not continue under new ownership.',
    prompt: 'List the trips, dates and amounts and confirm with management they had no business purpose.',
  },
  autoLeases: {
    what: 'vehicle lease costs for personal-use vehicles',
    why: 'The vehicles are used by the owner or family rather than in operations, so a buyer would not incur the cost.',
    prompt: 'Identify each vehicle, its user and the share of personal use.',
  },
  mealsEntertainment: {
    what: 'personal meals and entertainment',
    why: 'The spending benefits the current owner rather than customers or employees.',
    prompt: 'Describe the spending and the share treated as personal.',
  },
  clubDues: {
    what: 'club dues and memberships',
    why: 'The memberships serve the owner personally and would not be continued by a buyer.',
    prompt: 'List the memberships and confirm they have no business purpose.',
  },
  legalSettlements: {
    what: 'legal settlement and related costs',
    why: 'The settlement resolved a specific matter that is not expected to recur.',
    prompt: 'Describe the matter, its resolution and whether any related claims remain open.',
  },
  majorRepairs: {
    what: 'major repair costs',
    why: 'The repairs were a one-time event, distinct from the routine repairs and maintenance the business incurs each year.',
    prompt: 'Describe the repairs, the vendor and dates, and confirm they are not routine maintenance or a deferred capital need.',
  },
  consulting: {
    what: 'consulting fees for a discrete project',
    why: 'The engagement was for a specific project that has ended and is not expected to recur.',
    prompt: 'Name the consultant, the project and its completion date.',
  },
  erpInstall: {
    what: 'accounting or ERP system implementation costs',
    why: 'Implementation is a one-time cost; ongoing license and support fees remain in operating expenses.',
    prompt: 'Describe the system, the implementation dates and the ongoing costs that remain.',
  },
  relocation: {
    what: 'relocation costs',
    why: 'The move was a one-time event that is not expected to recur.',
    prompt: 'Describe the relocation, its timing and any continuing occupancy cost changes.',
  },
  assetSales: {
    what: 'gains on the sale of assets',
    why: 'Asset sales are not part of ongoing operations.',
    prompt: 'Identify the assets sold, the dates and the proceeds.',
  },
  insuranceProceeds: {
    what: 'insurance proceeds',
    why: 'The proceeds relate to a specific claim and are not part of ongoing operations.',
    prompt: 'Describe the claim and whether any related costs remain in expenses.',
  },
  oneTimeContract: {
    what: 'revenue from a one-time contract',
    why: 'The contract is not expected to be renewed or repeated.',
    prompt: 'Name the customer and contract and explain why it will not recur.',
  },
};

const BUCKET_EVIDENCE: Record<SdeBucket, string> = {
  OWNER_COMP: 'payroll records and the market compensation source',
  PERSONAL: "receipts or statements and management's confirmation of personal use",
  NON_RECURRING: 'invoices and evidence that the expense will not recur',
  ONE_TIME_REVENUE: 'deposit detail and the underlying agreement',
};

const GLOSSARY: Array<[string, string]> = [
  ['AR', 'Accounts receivable'],
  ['EBITDA', 'Earnings before net interest expense, income tax expense, depreciation and amortization'],
  ['FTE', 'Full-time employee'],
  ['GAAP', 'Generally accepted accounting principles in the United States'],
  ['GL', 'General ledger'],
  ['LOI', 'Letter of intent'],
  ['Management', 'Shareholder – Shareholder; Accountant – Accounting Manager; Accountant advisor – Accounting Advisor; Outside advisor – Outside Advisor'],
  ['NNN', 'Triple net lease'],
  ['NQ', 'Not quantified'],
  ['NWC', 'Net working capital'],
  ['Opex', 'Operating expenses'],
  ['PTO', 'Paid time off'],
  ['R&M', 'Repairs and maintenance'],
];

const DOCUMENT_DONE_STATUSES = new Set(['RECEIVED', 'FILED', 'REVIEWED', 'NOT_NEEDED']);

const DOCUMENT_STATUS_LABELS: Record<string, string> = {
  NOT_REQUESTED: 'Not requested',
  REQUESTED: 'Requested',
  RECEIVED: 'Received',
  FILED: 'Received',
  REVIEWED: 'Reviewed',
  NOT_NEEDED: 'Not required',
};
const RECEIVED = new Set(['RECEIVED', 'FILED', 'REVIEWED']);

const CREDIT_QUESTIONS: Array<[RegExp, string]> = [
  [/accounting-system|trial balance/i, 'Do the books used in this report come from the complete general ledger?'],
  [/monthly income statements/i, 'Do the monthly statements tie to the general ledger and the returns?'],
  [/general ledger/i, 'Can each adjustment and exception be traced to individual entries?'],
  [/bank reconciliation/i, 'Were the books reconciled to the bank each month?'],
  [/receivables aging|customer data/i, 'How concentrated and collectible are sales?'],
  [/bank statements/i, 'Do deposits and withdrawals support reported revenue and expenses?'],
  [/merchant processor/i, 'What supports card sales, fees netted and settlement timing?'],
  [/company-card/i, 'Which expenses were paid by card, and are any personal?'],
  [/account inventory/i, 'Are all business bank accounts included in the Cash Proof?'],
  [/business tax returns/i, 'Do filed returns agree with book revenue?'],
  [/irs transcripts/i, 'Do IRS records agree with the filed returns?'],
  [/cpa-prepared/i, 'Do outside financial statements agree with the books?'],
  [/add-backs/i, 'Is each EBITDA adjustment supported and non-recurring?'],
  [/owner and family payroll/i, 'What replacement cost is needed to operate after the seller leaves?'],
  [/related-party/i, 'Which related-party costs continue after closing?'],
  [/loan notes|debt schedules/i, 'Which debt is repaid at closing, and what interest remains?'],
  [/lease agreements/i, 'What rent, escalators and assignment conditions transfer?'],
  [/asset sales|insurance proceeds|owner contribution/i, 'Which deposits are non-operating and excluded from revenue?'],
  [/customer contracts/i, 'Which revenue is contracted, and does it transfer?'],
  [/fixed-asset|maintenance/i, 'Is maintenance deferred, and what capital spending is needed?'],
];

const creditQuestion = (requirement: string) =>
  CREDIT_QUESTIONS.find(([pattern]) => pattern.test(requirement))?.[1] ?? 'What does this record support in the credit decision?';

export function buildSbaQoeReport(input: SbaQoeReportInput): SbaQoeReport {
  const { periods, bookMonths, earnings, cashProof: cp, tracker } = input;
  const [fyPrior, fyLatest, ttm] = periods;
  const books = Object.fromEntries(periods.map((p) => [p.key, bookTotals(p, bookMonths)])) as Record<string, BookTotals>;
  const revenue = Object.fromEntries(periods.map((p) => [p.key, revenueRoll(cp, p, books[p.key].complete)])) as Record<string, RevenueRoll | Unavailable>;
  const expense = Object.fromEntries(periods.map((p) => [p.key, expenseRoll(cp, p, books[p.key].complete)])) as Record<string, ExpenseRoll | Unavailable>;
  const register = buildRegister(periods, earnings);
  const reportable = reportablePeriods(periods, books);
  const periodHeaders = periods.map((p) => p.label);
  const numericPeriodColumns = periods.map((_, i) => i + 1);
  const each = (fn: (p: SbaPeriod) => string) => periods.map(fn);
  const ifBooks = (p: SbaPeriod, fn: () => string) => (books[p.key].complete ? fn() : OPEN);
  const bookIssues = () => periods.map((p) => bookIssue(p, books[p.key]));
  const adjustmentTotal = (p: SbaPeriod) => sum(register.map((r) => r.amounts[p.key]));
  const pendingTotal = (p: SbaPeriod) =>
    sum(register.filter((r) => !lineSupported(r.lines[p.key])).map((r) => r.amounts[p.key]));
  const pendingLines = register.filter((r) => registerIsPending(r, reportable));
  const docRequirement = (pattern: RegExp) => tracker?.documentRequirements.find((d) => pattern.test(d.requirement)) ?? null;
  const docStatus = (pattern: RegExp) => {
    const requirement = docRequirement(pattern);
    return requirement ? DOCUMENT_STATUS_LABELS[requirement.status] || capitalize(requirement.status.toLowerCase().replaceAll('_', ' ')) : 'Not tracked';
  };
  const included = cp.accounts.filter((a) => a.included);
  const accountLabel = (id: string | null) => {
    const account = cp.accounts.find((a) => a.id === id);
    if (!account) return 'Unassigned';
    return [account.bankName || account.accountName, account.accountLast4].filter(Boolean).join(' ');
  };
  const taxEntry = (p: SbaPeriod) => cp.taxReturns.find((t) => t.key === p.key) ?? null;
  const ttmEnd = ttm.months[ttm.months.length - 1];

  // ---------- 2. Engagement Summary ----------
  const dateOnly = (value: string | null) => (value ? monthDayYear(value.slice(0, 10)) : null);
  const engagementRows: SbaTableRow[] = [
    ['Target and seller', [input.company.name, input.company.address].filter(Boolean).join(', ')],
    [
      'Buyer and transaction',
      [
        tracker?.engagementType,
        tracker?.transactionType && tracker.transactionType !== tracker.engagementType ? tracker.transactionType : null,
        `Proposed borrower: ${tracker?.proposedBorrower || 'not entered'}`,
        `Business purchase price: ${tracker?.businessPurchasePrice || 'not entered'}`,
        tracker?.buyerOrBrokerName ? `Buyer or broker: ${tracker.buyerOrBrokerName}` : null,
      ]
        .filter(Boolean)
        .join('. ') + '.',
    ],
    [
      'Engaging lender',
      [
        tracker?.lenderName || tracker?.preparedFor || 'Not entered',
        tracker?.lenderAddress,
        tracker?.loanOfficerName ? `Loan officer: ${tracker.loanOfficerName}` : null,
        `SBA loan number: ${tracker?.sbaLoanNumber || 'not entered'}`,
      ]
        .filter(Boolean)
        .join('. ') + '.',
    ],
    [
      'Engagement and status',
      [
        `Engagement letter dated ${dateOnly(tracker?.engagementLetterDate ?? null) || 'not entered'}`,
        `report dated ${monthDayYear(input.reportDate)}`,
        tracker?.reportDueDate ? `report due ${dateOnly(tracker.reportDueDate)}` : null,
        `complete seller documents received: ${tracker?.sellerDocumentsComplete ? 'yes' : 'no'}`,
      ]
        .filter(Boolean)
        .join('; ') + '.',
    ],
    [
      'Responsible professional',
      [
        `Engagement partner: ${tracker?.engagementPartner || tracker?.teamLeadName || 'not entered'}`,
        tracker?.accountManagerName ? `Account manager: ${tracker.accountManagerName}` : null,
        tracker?.corelyticsAccountant ? `Accountant: ${tracker.corelyticsAccountant}` : null,
      ]
        .filter(Boolean)
        .join('. ') + '.',
    ],
    [
      'Reporting periods',
      `${periods.map((p) => `${p.label} (${monthLabel(p.months[0])} – ${monthLabel(p.months[p.months.length - 1])})`).join('; ')}.${
        cp.engagement ? ` Cash Proof review period ${monthLabel(cp.engagement.periodStartMonth)} – ${monthLabel(cp.engagement.periodEndMonth)}.` : ''
      }`,
    ],
    [
      'Scope and intended use',
      `${tracker?.modulesEngaged || 'Quality of Earnings and Cash Proof'} for ${tracker?.lenderName || tracker?.preparedFor || 'the lender'} on this transaction${
        tracker?.preparedUnder ? `, prepared under ${tracker.preparedUnder.toLowerCase()}` : ''
      }. The procedures provide no audit, review, compilation or assurance.`,
    ],
    ['Policy reference', SBA_POLICY_REFERENCE],
    ['Presentation', 'Amounts are U.S. dollars to the cent. "Open" marks an amount the available records cannot yet support.'],
  ].map(([label, detail]) => ({ cells: [label, detail] }));

  // ---------- 2. Credit summary ----------
  const cashProofStatus = (p: SbaPeriod) => {
    const r = revenue[p.key];
    const e = expense[p.key];
    if (isUnavailable(r) || isUnavailable(e)) return 'Not covered';
    const statuses = [r.status, e.status];
    if (statuses.includes('INCOMPLETE')) return 'Incomplete';
    if (statuses.includes('VARIANCE')) return 'Variance';
    if (statuses.includes('EXPLAINED')) return 'Explained';
    return 'Reconciled';
  };
  const samplesIn = (p: SbaPeriod) => cp.samples.filter((s) => p.months.includes(s.month) && included.some((a) => a.id === s.bankAccountId));
  const openExceptionsIn = (p: SbaPeriod) =>
    cp.transactionExceptions.filter((e) => e.status === 'OPEN' && (e.date ? p.months.includes(e.date.slice(0, 7)) : e.month ? p.months.includes(e.month) : false));
  const creditSummary: SbaTable = {
    id: 'table-1',
    title: 'Table 3. Earnings and Cash Proof at a glance',
    columns: ['Line item', ...periodHeaders, 'Source / disposition'],
    numeric: numericPeriodColumns,
    rows: [
      { cells: ['Reported net revenue', ...each((p) => ifBooks(p, () => money(books[p.key].revenue))), joinIssues('Monthly income statement from the general ledger.', bookIssues())] },
      {
        cells: [
          'Reported gross profit and margin',
          ...each((p) => ifBooks(p, () => `${money(books[p.key].grossProfit)} / ${pct(ratio(books[p.key].grossProfit, books[p.key].revenue))}`)),
          joinIssues('Revenue less cost of goods sold.', bookIssues()),
        ],
      },
      {
        cells: [
          'Reported EBITDA',
          ...each((p) => ifBooks(p, () => money(earnings[p.key]?.ebitda ?? books[p.key].ebitda))),
          joinIssues('See Table 4.', bookIssues()),
        ],
      },
      {
        cells: [
          'Net supported adjustments',
          ...each((p) => ifBooks(p, () => signedMoney(adjustmentTotal(p)))),
          joinIssues(`${register.filter((r) => periods.some((p) => r.amounts[p.key])).length} adjustment lines. See Exhibit C.`, bookIssues()),
        ],
      },
      {
        tone: 'total',
        cells: [
          'Supported normalized EBITDA',
          ...each((p) => ifBooks(p, () => money((earnings[p.key]?.ebitda ?? books[p.key].ebitda) + adjustmentTotal(p)))),
          joinIssues('Reported EBITDA plus net supported adjustments.', bookIssues()),
        ],
      },
      {
        cells: [
          'Material pending EBITDA items',
          ...each((p) => ifBooks(p, () => (Math.abs(pendingTotal(p)) >= 0.5 ? signedMoney(pendingTotal(p)) : 'None'))),
          pendingLines.length
            ? `${pendingLines.map((r) => `${r.id} ${r.label}`).join(', ')} ${pendingLines.length === 1 ? 'has' : 'have'} no supporting note.`
            : 'Every adjustment has a supporting note.',
        ],
      },
      {
        cells: [
          'Receipts variance vs. books',
          ...each((p) => {
            const r = revenue[p.key];
            return isUnavailable(r) ? OPEN : differenceText(r.difference, r.variancePct);
          }),
          joinIssues('Deposits-to-revenue proof. See Table 12.', periods.map((p) => revenueIssue(p, revenue[p.key]))),
        ],
      },
      {
        cells: [
          'Expense variance vs. books',
          ...each((p) => {
            const e = expense[p.key];
            return isUnavailable(e) ? OPEN : differenceText(e.difference, e.variancePct);
          }),
          joinIssues('Disbursements-to-expenses proof. See Table 13.', periods.map((p) => expenseIssue(p, expense[p.key]))),
        ],
      },
      {
        cells: [
          'Cash Proof status',
          ...each(cashProofStatus),
          periods
            .map((p) => {
              const sampled = samplesIn(p);
              const tied = sampled.filter((s) => s.status === 'TIED' || s.status === 'CLEARED').length;
              const open = openExceptionsIn(p).length;
              return `${p.label}: ${tied} of ${sampled.length} sampled tie-outs tied or cleared; ${open} open transaction exception${open === 1 ? '' : 's'}.`;
            })
            .join(' '),
        ],
      },
    ],
  };

  const creditDiscussion = buildCreditDiscussion();
  function buildCreditDiscussion(): SbaParagraph[] {
    if (!books[ttm.key].complete) return [];
    const prior = [fyLatest, fyPrior].find((p) => books[p.key].complete) ?? null;
    const cur = books[ttm.key];
    const ebitdaOf = (p: SbaPeriod) => earnings[p.key]?.ebitda ?? books[p.key].ebitda;
    const moves = (p: SbaPeriod) => register.filter((r) => Math.abs(r.amounts[p.key]) >= 0.5);
    const paragraphs: SbaParagraph[] = [];

    const grossMargin = ratio(cur.grossProfit, cur.revenue);
    let grossMarginChange: MarginChange | null = null;
    let revenueText = `Reported net revenue for the twelve months ended ${longMonth(ttmEnd)} was ${money(cur.revenue)}.`;
    if (prior) {
      const pb = books[prior.key];
      const diff = cur.revenue - pb.revenue;
      revenueText += ` That is ${money(Math.abs(diff))}${pb.revenue ? `, or ${pct(ratio(Math.abs(diff), pb.revenue))},` : ''} ${diff >= 0 ? 'more' : 'less'} than the ${money(pb.revenue)} reported for ${prior.label}.`;
      const gpDiff = cur.grossProfit - pb.grossProfit;
      revenueText += ` Gross profit ${gpDiff >= 0 ? 'rose' : 'fell'} ${money(Math.abs(gpDiff))} to ${money(cur.grossProfit)}.`;
      const priorMargin = ratio(pb.grossProfit, pb.revenue);
      if (priorMargin !== null && grossMargin !== null) {
        grossMarginChange = marginChange(priorMargin, grossMargin);
        if (grossMarginChange === 'held') {
          revenueText += ` The gross margin held at ${pct(grossMargin)}.`;
        } else {
          const salesVerb = diff >= 0 ? 'grew' : 'fell';
          const pace = (grossMarginChange === 'down') === (diff >= 0) ? 'faster' : 'more slowly';
          revenueText += ` The gross margin ${grossMarginChange === 'down' ? 'narrowed' : 'widened'} from ${pct(priorMargin)} to ${pct(grossMargin)}, so cost of goods sold ${salesVerb} ${pace} than sales.`;
        }
      }
    } else if (grossMargin !== null) {
      revenueText += ` Gross profit was ${money(cur.grossProfit)}, a ${pct(grossMargin)} gross margin.`;
    }
    paragraphs.push({ heading: 'Revenue and gross margin', text: revenueText });

    const ebitda = ebitdaOf(ttm);
    const ebitdaMargin = ratio(ebitda, cur.revenue);
    let earningsText: string;
    if (prior) {
      const priorEbitda = ebitdaOf(prior);
      const diff = ebitda - priorEbitda;
      earningsText = `Reported EBITDA ${diff >= 0 ? 'rose' : 'fell'} from ${money(priorEbitda)} in ${prior.label} to ${money(ebitda)} for the TTM, ${diff >= 0 ? 'an increase' : 'a decrease'} of ${money(Math.abs(diff))}${priorEbitda > 0 ? ` (${pct(ratio(Math.abs(diff), priorEbitda))})` : ''}.`;
      const priorMargin = ratio(priorEbitda, books[prior.key].revenue);
      if (priorMargin !== null && ebitdaMargin !== null) {
        const change = marginChange(priorMargin, ebitdaMargin);
        earningsText +=
          change === 'held'
            ? ` The EBITDA margin held at ${pct(ebitdaMargin)}.`
            : ` The EBITDA margin ${change === 'up' ? 'improved' : 'declined'} from ${pct(priorMargin)} to ${pct(ebitdaMargin)}.`;
        if (change !== 'held') earningsText += ` ${earningsDriver(change, grossMarginChange)}`;
      }
    } else {
      earningsText = `Reported EBITDA for the TTM was ${money(ebitda)}${ebitdaMargin !== null ? `, a ${pct(ebitdaMargin)} margin` : ''}.`;
    }
    paragraphs.push({ heading: 'Earnings', text: earningsText });

    const ttmMoves = moves(ttm);
    const ttmTotal = adjustmentTotal(ttm);
    const normalized = ebitda + ttmTotal;
    const normalizedMargin = ratio(normalized, cur.revenue);
    const marginText = normalizedMargin !== null ? `, a ${pct(normalizedMargin)} margin` : '';
    const direction = ttmTotal >= 0 ? 'raises' : 'lowers';
    let normalizationText: string;
    if (ttmMoves.length === 0) {
      normalizationText = `No adjustments affect the TTM, so normalized EBITDA equals reported EBITDA of ${money(ebitda)}.`;
    } else if (ttmMoves.length === 1) {
      const [only] = ttmMoves;
      normalizationText = `One adjustment affects the TTM: ${describeAdjustment(only, only.amounts[ttm.key])} (${only.id}). It ${direction} normalized EBITDA to ${money(normalized)}${marginText}.`;
    } else {
      const largest = [...ttmMoves].sort((a, b) => Math.abs(b.amounts[ttm.key]) - Math.abs(a.amounts[ttm.key])).slice(0, 3);
      normalizationText =
        `${capitalize(numberWord(ttmMoves.length))} adjustments affect the TTM, netting to ${signedMoney(ttmTotal)}. ` +
        `${ttmMoves.length <= 3 ? 'They are' : 'The largest are'} ${joinAnd(largest.map((r) => `${describeAdjustment(r, r.amounts[ttm.key])} (${r.id})`))}. ` +
        `Together they ${ttmTotal >= 0 ? 'raise' : 'lower'} normalized EBITDA to ${money(normalized)}${marginText}.`;
    }
    if (prior) {
      const priorMoves = moves(prior);
      const priorNormalized = ebitdaOf(prior) + adjustmentTotal(prior);
      if (priorMoves.length === 0) {
        normalizationText += ` ${prior.label} has no adjustments, so normalized EBITDA equals reported EBITDA of ${money(ebitdaOf(prior))}.`;
      } else if (priorMoves.length === 1) {
        const [only] = priorMoves;
        normalizationText += ` In ${prior.label} the only adjustment is ${describeAdjustment(only, only.amounts[prior.key])} (${only.id}), for normalized EBITDA of ${money(priorNormalized)}.`;
      } else {
        normalizationText += ` In ${prior.label}, ${numberWord(priorMoves.length)} adjustments net to ${signedMoney(adjustmentTotal(prior))}, for normalized EBITDA of ${money(priorNormalized)}.`;
      }
    }
    const discussed = [ttm, prior].filter((p): p is SbaPeriod => !!p);
    const affecting = register.filter((r) => discussed.some((p) => Math.abs(r.amounts[p.key]) >= 0.5));
    const unsupported = affecting.filter((r) => discussed.some((p) => Math.abs(r.amounts[p.key]) >= 0.5 && !lineSupported(r.lines[p.key])));
    if (unsupported.length) {
      const subject =
        unsupported.length < affecting.length
          ? `${joinAnd(unsupported.map((r) => r.id))} ${unsupported.length === 1 ? 'is' : 'are'}`
          : affecting.length === 1
            ? 'This adjustment is'
            : affecting.length === 2
              ? 'Both adjustments are'
              : `All ${numberWord(affecting.length)} adjustments are`;
      normalizationText += ` ${subject} still awaiting supporting documentation.`;
      const pendingTtm = sum(ttmMoves.filter((r) => !lineSupported(r.lines[ttm.key])).map((r) => r.amounts[ttm.key]));
      if (Math.abs(pendingTtm) >= 0.5) {
        const documented = normalized - pendingTtm;
        const pendingCount = ttmMoves.filter((r) => !lineSupported(r.lines[ttm.key])).length;
        normalizationText +=
          ` Until it is received, the lender should treat ${money(documented)} of ${Math.abs(documented - ebitda) < 0.5 ? 'reported EBITDA' : 'EBITDA after supported adjustments'} as the documented TTM earnings` +
          ` and the ${money(Math.abs(pendingTtm))} ${pendingCount === 1 ? (pendingTtm >= 0 ? 'add-back' : 'deduction') : 'of pending adjustments'} as conditional.`;
      }
    }
    normalizationText += ' Normalized EBITDA is the earnings figure carried into the debt-service coverage analysis.';
    paragraphs.push({ heading: 'Normalization', text: normalizationText });

    const status = cashProofStatus(ttm);
    if (status !== 'Not covered') {
      let cashText =
        status === 'Reconciled'
          ? 'The proof of cash for the TTM reconciles to the books.'
          : status === 'Explained'
            ? 'The proof of cash for the TTM reconciles to the books, with the remaining differences explained in Section 9.'
            : 'The proof of cash for the TTM is in progress.';
      const sampled = samplesIn(ttm);
      const tied = sampled.filter((s) => s.status === 'TIED' || s.status === 'CLEARED').length;
      if (sampled.length) {
        cashText +=
          tied === sampled.length
            ? ` All ${numberWord(sampled.length)} sampled month-end balances tie to the bank statements or have been cleared.`
            : ` ${capitalize(numberWord(tied))} of ${numberWord(sampled.length)} sampled month-end balances tie to the bank statements or have been cleared.`;
      }
      const open = openExceptionsIn(ttm).length;
      cashText += open
        ? ` ${capitalize(numberWord(open))} bank transaction${open === 1 ? ' remains' : 's remain'} open and ${open === 1 ? 'is' : 'are'} itemized in Exhibit G.`
        : ' No bank transactions remain open.';
      paragraphs.push({ heading: 'Cash Proof', text: cashText });
    }
    return paragraphs;
  }

  // ---------- 3. Financial source reconciliation ----------
  const irsStatus = docStatus(/irs transcripts/i);
  const fiscal = periods.filter((p) => p.kind === 'FY');
  const EXTERNAL_SOURCE = 'CPA-prepared financial statements';
  const TRANSCRIPT_SOURCE = 'IRS tax return transcript';
  const returnForm = (p: SbaPeriod) => {
    const form = taxEntry(p)?.entry.form;
    return form ? TAX_RETURN_FORMS[form].label : 'Federal income tax return';
  };
  const returnDifference = (p: SbaPeriod) => {
    const taxRevenue = taxEntry(p)?.taxRevenue ?? null;
    return p.kind === 'FY' && books[p.key].complete && taxRevenue !== null ? round2(books[p.key].revenue - taxRevenue) : null;
  };
  const reconciliationRows: SbaTableRow[] = [];
  for (const p of periods) {
    const b = books[p.key];
    const taxRevenue = p.kind === 'FY' ? (taxEntry(p)?.taxRevenue ?? null) : null;
    const difference = returnDifference(p);
    reconciliationRows.push({
      cells: [
        `${p.label} revenue`,
        ifBooks(p, () => money(b.revenue)),
        p.kind === 'FY' ? EXTERNAL_SOURCE : NONE,
        p.kind !== 'FY' ? NONE : taxRevenue === null ? returnForm(p) : money(taxRevenue),
        p.kind === 'FY' ? TRANSCRIPT_SOURCE : NONE,
        p.kind !== 'FY'
          ? 'General ledger. Tax returns and outside statements cover fiscal years only.'
          : difference === null
            ? `General ledger; ${returnForm(p)} gross receipts.`
            : Math.abs(difference) < 0.005
              ? 'Books agree with the return.'
              : `Books ${difference < 0 ? 'lower' : 'higher'} by ${money(Math.abs(difference))} (${pct(ratio(Math.abs(difference), taxRevenue!), 2)} of return).`,
      ],
    });
  }
  for (const p of periods) {
    const b = books[p.key];
    reconciliationRows.push({
      cells: [
        `${p.label} COGS / operating expenses`,
        ifBooks(p, () => `${money(b.cogs)} / ${money(b.operatingExpense)}`),
        p.kind === 'FY' ? EXTERNAL_SOURCE : NONE,
        p.kind === 'FY' ? returnForm(p) : NONE,
        p.kind === 'FY' ? TRANSCRIPT_SOURCE : NONE,
        'General ledger. Operating expenses exclude interest and depreciation.',
      ],
    });
  }
  for (const p of periods) {
    const b = books[p.key];
    reconciliationRows.push({
      cells: [
        `${p.label} interest / D&A / pretax income`,
        ifBooks(p, () => `${money(b.interest)} / ${money(b.depreciationAmortization)} / ${money(b.pretax)}`),
        p.kind === 'FY' ? EXTERNAL_SOURCE : NONE,
        p.kind === 'FY' ? returnForm(p) : NONE,
        p.kind === 'FY' ? TRANSCRIPT_SOURCE : NONE,
        'General ledger monthly income statements.',
      ],
    });
  }
  const sourceReconciliation: SbaTable = {
    id: 'table-2',
    title: 'Table 2. Four-source financial reconciliation',
    columns: ['Period / line', 'Internal books', 'External financials', 'Filed return', 'IRS transcript', 'Difference / source'],
    numeric: [1, 3],
    rows: reconciliationRows,
  };

  const reconciliationDiscussion: SbaParagraph[] = [];
  {
    const compared = fiscal.filter((p) => returnDifference(p) !== null);
    if (compared.length) {
      const latest = compared[compared.length - 1];
      const difference = returnDifference(latest)!;
      const taxRevenue = taxEntry(latest)!.taxRevenue!;
      const share = ratio(Math.abs(difference), taxRevenue) ?? 0;
      const agreement = Math.abs(difference) < 0.005 ? 'agrees with' : share < 1 ? 'agrees closely with' : share < 5 ? 'differs modestly from' : 'differs materially from';
      let text = `Revenue in the books ${agreement} the filed returns.`;
      text +=
        Math.abs(difference) < 0.005
          ? ` For ${latest.label}, book revenue of ${money(books[latest.key].revenue)} matches the gross receipts on the ${returnForm(latest)}.`
          : ` For ${latest.label}, book revenue of ${money(books[latest.key].revenue)} is ${money(Math.abs(difference))} (${pct(share, 2)}) ${difference < 0 ? 'lower' : 'higher'} than the ${money(taxRevenue)} of gross receipts on the ${returnForm(latest)}.`;
      if (share >= 5) text += ' The difference should be reconciled before the earnings in this report are relied on.';
      for (const p of compared.slice(0, -1)) {
        const d = returnDifference(p)!;
        text += Math.abs(d) < 0.005 ? ` ${p.label} book revenue also matches its return.` : ` ${p.label} book revenue is ${money(Math.abs(d))} ${d < 0 ? 'lower' : 'higher'} than its return.`;
      }
      reconciliationDiscussion.push({ heading: 'Books and tax returns', text });
    }
    if (books[ttm.key].complete) {
      const b = books[ttm.key];
      let text = `Tax returns cover fiscal years only, so TTM revenue of ${money(b.revenue)} is tested against bank deposits in the Cash Proof in Section 9.`;
      const latestFy = [...fiscal].reverse().find((p) => books[p.key].complete);
      const pretaxParts = [latestFy && `${money(books[latestFy.key].pretax)} for ${latestFy.label}`, `${money(b.pretax)} for the TTM`].filter(Boolean);
      text += ` The books report pretax income of ${joinAnd(pretaxParts as string[])}`;
      const fyInterest = latestFy ? books[latestFy.key].interest : 0;
      text +=
        fyInterest && b.interest
          ? `, after interest expense of ${money(fyInterest)} and ${money(b.interest)} respectively.`
          : b.interest
            ? `, after TTM interest expense of ${money(b.interest)}.`
            : '.';
      reconciliationDiscussion.push({ heading: 'Trailing twelve months', text });
    }
  }

  // ---------- 4. Earnings normalization ----------
  const earn = (p: SbaPeriod) => earnings[p.key];
  const earningsValue = (p: SbaPeriod, fn: (e: SbaPeriodEarnings) => number) => {
    const e = earn(p);
    return books[p.key].complete && e ? money(fn(e)) : OPEN;
  };
  const normalization: SbaTable = {
    id: 'table-3',
    title: 'Table 4. Reported-to-normalized EBITDA',
    columns: ['Line item', ...periodHeaders, 'Source / disposition'],
    numeric: numericPeriodColumns,
    rows: [
      { cells: ['Reported net income', ...each((p) => earningsValue(p, (e) => e.netIncome)), joinIssues('After income taxes.', bookIssues())] },
      { cells: ['Add interest expense', ...each((p) => earningsValue(p, (e) => e.interest)), 'Interest expense in the books.'] },
      {
        cells: [
          'Add income tax, depreciation and amortization',
          ...each((p) => earningsValue(p, (e) => e.incomeTaxes + e.depreciationAmortization)),
          'Income taxes plus depreciation and amortization in the books.',
        ],
      },
      { tone: 'subtotal', cells: ['Reported EBITDA', ...each((p) => earningsValue(p, (e) => e.ebitda)), 'Same basis as the Quality of Earnings page.'] },
      { cells: ['Net supported adjustments', ...each((p) => ifBooks(p, () => signedMoney(adjustmentTotal(p)))), 'Sum of the adjustments below. See Exhibit C.'] },
      {
        tone: 'total',
        cells: ['Supported normalized EBITDA', ...each((p) => earningsValue(p, (e) => e.ebitda + adjustmentTotal(p))), 'Earnings input for debt-service coverage.'],
      },
      ...register.map((r) => ({
        cells: [
          `${r.id} ${r.label}`,
          ...each((p) => (!books[p.key].complete ? OPEN : Math.abs(r.amounts[p.key]) >= 0.5 ? signedMoney(r.amounts[p.key]) : NONE)),
          registerEvidence(r, periods),
        ],
      })),
    ],
  };

  const normalizationDiscussion: SbaParagraph[] = [];
  {
    const shown = [ttm, [fyLatest, fyPrior].find((p) => books[p.key].complete && earn(p)) ?? null].filter(
      (p): p is SbaPeriod => !!p && books[p.key].complete && !!earn(p),
    );
    const bridge = (p: SbaPeriod) => {
      const e = earn(p)!;
      const parts = [
        Math.abs(e.interest) >= 0.5 ? `${money(e.interest)} of interest expense` : null,
        Math.abs(e.incomeTaxes) >= 0.5 ? `${money(e.incomeTaxes)} of income taxes` : null,
        Math.abs(e.depreciationAmortization) >= 0.5 ? `${money(e.depreciationAmortization)} of depreciation and amortization` : null,
      ].filter((part): part is string => !!part);
      return { e, parts };
    };
    const [current, prior] = shown;
    if (current) {
      const { e, parts } = bridge(current);
      let text = parts.length
        ? `For the ${current.kind === 'TTM' ? 'TTM' : current.label}, net income of ${money(e.netIncome)} becomes reported EBITDA of ${money(e.ebitda)} after adding back ${joinAnd(parts)}.`
        : `For the ${current.kind === 'TTM' ? 'TTM' : current.label}, net income and reported EBITDA are both ${money(e.ebitda)}; the books record no interest, income taxes, depreciation or amortization.`;
      if (prior) {
        const p = bridge(prior);
        text += ` For ${prior.label}, net income of ${money(p.e.netIncome)} becomes reported EBITDA of ${money(p.e.ebitda)} on the same basis.`;
      }
      text += ' Interest is added back because debt service on the proposed loan is evaluated separately.';
      normalizationDiscussion.push({ heading: 'Bridge to EBITDA', text });

      const moved = (p: SbaPeriod) => register.filter((r) => Math.abs(r.amounts[p.key]) >= 0.5);
      const item = (r: RegisterLine, p: SbaPeriod) => `${r.id} ${r.label.toLowerCase()} (${signedMoney(r.amounts[p.key])})`;
      const share = (p: SbaPeriod) => ratio(Math.abs(adjustmentTotal(p)), earn(p)!.ebitda);
      const currentMoves = moved(current);
      let adjustments: string;
      if (!currentMoves.length) {
        adjustments = `No adjustments are recorded for the ${current.kind === 'TTM' ? 'TTM' : current.label}.`;
      } else {
        const currentShare = share(current);
        adjustments = `TTM adjustments net to ${signedMoney(adjustmentTotal(current))}${currentShare !== null ? `, equal to ${pct(currentShare)} of reported EBITDA` : ''}.`;
        const buckets = SDE_BUCKETS.filter((bucket) => currentMoves.some((r) => r.bucket === bucket));
        adjustments +=
          buckets.length === 1
            ? ` All of it relates to ${BUCKET_NOUNS[buckets[0]]}: ${joinAnd(currentMoves.map((r) => item(r, current)))}.`
            : ` By category: ${buckets
                .map((bucket) => {
                  const inBucket = currentMoves.filter((r) => r.bucket === bucket);
                  return `${BUCKET_NOUNS[bucket]} ${signedMoney(sum(inBucket.map((r) => r.amounts[current.key])))} (${inBucket.map((r) => r.id).join(', ')})`;
                })
                .join('; ')}.`;
        if (currentShare !== null && currentShare >= 25) {
          adjustments += ' Adjustments of this size relative to reported EBITDA warrant close review of their support.';
        }
      }
      if (prior) {
        const priorMoves = moved(prior);
        const priorShare = share(prior);
        adjustments += priorMoves.length
          ? ` ${prior.label} adjustments net to ${signedMoney(adjustmentTotal(prior))}${priorShare !== null ? ` (${pct(priorShare)} of reported EBITDA)` : ''}, from ${joinAnd(priorMoves.map((r) => item(r, prior)))}.`
          : ` ${prior.label} has no adjustments.`;
      }
      if (currentMoves.length || (prior && moved(prior).length)) adjustments += ' Exhibit C sets out the accounts and evidence behind each adjustment.';
      normalizationDiscussion.push({ heading: 'Adjustments', text: adjustments });
    }
  }

  const normalizationNarrative: SbaNarrative[] = [];
  {
    const paragraphOf = (text: string): BusinessOverviewNarrativeSegment => ({ type: 'paragraph', text });
    const shown = reportable.filter((p) => earn(p));
    const latest = shown.find((p) => p.kind === 'TTM') ?? shown[shown.length - 1] ?? null;
    const made = register.filter((r) => shown.some((p) => Math.abs(r.amounts[p.key]) >= 0.5));
    const considered = register.filter((r) => !made.includes(r));
    const amountsText = (r: RegisterLine) => {
      const hit = shown.filter((p) => Math.abs(r.amounts[p.key]) >= 0.5);
      const values = hit.map((p) => money(Math.abs(r.amounts[p.key])));
      return hit.length === 1
        ? `${values[0]} for ${hit[0].label}`
        : `${joinAnd(values)} for ${joinAnd(hit.map((p) => p.label))}, respectively`;
    };
    const accountsOf = (r: RegisterLine) => [
      ...new Set(
        shown.flatMap((p) => (r.lines[p.key]?.accounts ?? []).map((a) => [a.accountCode, a.accountName].filter(Boolean).join(' '))).filter(Boolean),
      ),
    ];
    const summary = made.map((r, index): BusinessOverviewNarrativeSegment => {
      const copy = ADJUSTMENT_COPY[r.key] ?? BUCKET_COPY[r.bucket];
      const negative = shown.every((p) => r.amounts[p.key] <= 0);
      const verb = negative && r.bucket !== 'ONE_TIME_REVENUE' ? 'add' : 'remove';
      const accounts = accountsOf(r);
      const supported = shown.every((p) => Math.abs(r.amounts[p.key]) < 0.5 || lineSupported(r.lines[p.key]));
      const recurring = r.bucket === 'NON_RECURRING' && shown.filter((p) => Math.abs(r.amounts[p.key]) >= 0.5).length > 1;
      const text = [
        `${r.id} ${r.label} – Adjustments were made to ${verb} ${copy.what} of ${amountsText(r)}.`,
        copy.why,
        accounts.length ? `The amounts are drawn from the ${joinAnd(accounts)} account${accounts.length === 1 ? '' : 's'}.` : null,
        recurring ? 'Because the expense appears in more than one period, its non-recurring nature should be confirmed with management.' : null,
        supported
          ? 'Supporting documentation is on file and summarized in Exhibit C.'
          : `No supporting documentation is on file. The adjustment remains pending until the Company provides ${BUCKET_EVIDENCE[r.bucket]}.`,
        `[${copy.prompt}]`,
      ]
        .filter((part): part is string => !!part)
        .join(' ');
      return { type: 'numbered', marker: String(index + 1), text };
    });

    normalizationNarrative.push({
      heading: 'Adjustments to the income statements',
      segments: [
        paragraphOf(
          `The historical income statements (Table 5), the common-size cost structure, the ratio analysis and industry comparison in Section 3, and interviews with [names and titles of management interviewed] were reviewed to determine whether adjustments were needed to better reflect the ongoing earnings of the Company and its comparability to industry norms.`,
        ),
        paragraphOf(
          'Normalizing adjustments, also referred to as quality of earnings adjustments, reflect the economic results of operations that a prospective buyer with reasonable knowledge of the relevant facts might expect. They are not intended to present restated historical results or forecasts of future results. Types of normalizing adjustments include:',
        ),
        ...[
          'Non-recurring transactions, both income and expenses, that are not reasonably expected to recur in the foreseeable future.',
          'Non-operating items, including non-operating assets and liabilities and their related income and expenses.',
          'Excess compensation, perquisites, rent and similar effects of current ownership.',
          'Controlling ownership adjustments, such as adjusting compensation and benefits, removing discretionary spending, and adjusting for operating inefficiencies tied to current ownership, including related-party transactions.',
        ].map((text, i): BusinessOverviewNarrativeSegment => ({ type: 'numbered', marker: String(i + 1), text })),
        paragraphOf('Exhibit C lists the accounts and evidence behind each adjustment.'),
        ...(summary.length ? [paragraphOf('Below is a summary of the adjustments:'), ...summary] : [paragraphOf('No normalizing adjustments are recorded for the periods presented.')]),
      ],
    });

    const consideredText: string[] = [];
    const ownerSalaryAdjusted = made.some((r) => r.key === 'marketReplacementSalary');
    const otherConsidered = considered.filter((r) => ownerSalaryAdjusted || r.key !== 'marketReplacementSalary');
    if (otherConsidered.length) {
      consideredText.push(
        `The following items were considered with no adjustment recorded: ${joinAnd(otherConsidered.map((r) => `${r.id} ${r.label.toLowerCase()}`))}.`,
      );
    }
    if (!ownerSalaryAdjusted && latest) {
      const e = expense[latest.key];
      const draws = !isUnavailable(e) ? e.byCategory.DISB_OWNER_DRAWS ?? 0 : 0;
      consideredText.push(
        `No market replacement salary is recorded for the owner.${
          draws >= 0.5 ? ` Bank activity shows owner draws and distributions of ${money(draws)} in ${latest.label}, which suggests the owner is paid outside payroll.` : ''
        } If the owner works in the business, reported EBITDA overstates the earnings available to a buyer who must hire a manager to fill that role. [State the owner's role, hours and current compensation, and the market salary for the position in the Company's area.]`,
      );
    }
    if (consideredText.length) normalizationNarrative.push({ heading: 'Adjustments considered', segments: consideredText.map(paragraphOf) });

    if (latest && books[latest.key].complete) {
      const e = earn(latest)!;
      const normalized = e.ebitda + adjustmentTotal(latest);
      const pending = pendingTotal(latest);
      const prior = shown.filter((p) => p !== latest).pop();
      const parts = [
        `Normalized EBITDA for ${latest.label} is ${money(normalized)}, ${pct(ratio(normalized, books[latest.key].revenue))} of revenue, compared with reported EBITDA of ${money(e.ebitda)}.`,
      ];
      if (prior) {
        const priorNormalized = earn(prior)!.ebitda + adjustmentTotal(prior);
        parts.push(
          `For ${prior.label}, normalized EBITDA is ${money(priorNormalized)}, so normalized earnings ${normalized >= priorNormalized ? 'rose' : 'fell'} ${money(Math.abs(normalized - priorNormalized))}${
            priorNormalized ? ` (${pct(Math.abs(ratio(normalized - priorNormalized, priorNormalized) ?? 0))})` : ''
          } between the periods.`,
        );
      }
      if (Math.abs(pending) >= 0.5) {
        parts.push(
          `${money(Math.abs(pending))} of the ${latest.label} adjustments is pending support. Excluding it, normalized EBITDA would be ${money(normalized - pending)}, and the lender may wish to size debt service on that amount until the support is received.`,
        );
      }
      parts.push('[State which adjustments the lender should rely on for debt-service coverage and any further adjustments under discussion with management.]');
      normalizationNarrative.push({ heading: 'Normalized earnings', segments: [paragraphOf(parts.join(' '))] });
    }
  }

  // ---------- 5. Company background ----------
  const market = input.marketContext;
  const backgroundNarrative: SbaNarrative[] = [
    { heading: 'Company background and history', segments: parseBusinessOverviewNarrative(market?.background ?? '', 'No company background has been entered.') },
    {
      heading: 'Market position and competitive landscape',
      segments: parseBusinessOverviewNarrative(market?.marketPosition ?? '', 'No market position research has been entered.'),
    },
  ];
  const competitors: SbaTable[] = market?.competitors.length
    ? [
        {
          id: 'table-competitors',
          title: 'Table 1. Competitive landscape',
          columns: ['Competitor', 'NAICS', 'Location', 'Type', 'Revenue', 'Employees', 'Years', 'Threat'],
          numeric: [],
          nowrap: [1],
          rows: market.competitors.map((c) => ({ cells: [c.name, c.naics, c.location, c.type, c.revenue, c.employees, c.years, c.threat].map((v) => v || NONE) })),
        },
      ]
    : [];

  // ---------- 6. Financial executive summary ----------
  const ebitdaFor = (p: SbaPeriod) => earn(p)?.ebitda ?? books[p.key].ebitda;
  const netIncomeFor = (p: SbaPeriod) => earn(p)?.netIncome ?? books[p.key].pretax;
  const otherOpex = (p: SbaPeriod) => round2(books[p.key].operatingExpense - books[p.key].payroll - books[p.key].rent);
  /** The two fiscal years, or the latest fiscal year and the TTM when the earlier year's books are incomplete. */
  const trend =
    books[fyPrior.key].complete && books[fyLatest.key].complete
      ? { from: fyPrior, to: fyLatest }
      : books[fyLatest.key].complete && books[ttm.key].complete
        ? { from: fyLatest, to: ttm }
        : null;
  const inPeriod = (p: SbaPeriod) => (p.kind === 'TTM' ? `for the twelve months ended ${longMonth(ttmEnd)}` : `in ${p.label}`);
  const changeCell = (fn: (p: SbaPeriod) => number, kind: 'money' | 'points' = 'money') => {
    if (!trend) return NONE;
    const diff = fn(trend.to) - fn(trend.from);
    if (kind === 'points') return Math.abs(diff) < 0.05 ? NONE : `${diff > 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} pts`;
    const base = fn(trend.from);
    return Math.abs(diff) < 0.5 ? NONE : `${signedMoney(diff)}${base ? ` / ${pct(ratio(diff, base))}` : ''}`;
  };
  const marginOf = (fn: (p: SbaPeriod) => number) => (p: SbaPeriod) => ratio(fn(p), books[p.key].revenue) ?? 0;
  const incomeLine = (label: string, fn: (p: SbaPeriod) => number, tone?: SbaTableRow['tone']): SbaTableRow => ({
    tone,
    cells: [label, ...each((p) => ifBooks(p, () => money(fn(p)))), changeCell(fn)],
  });
  const marginLine = (label: string, fn: (p: SbaPeriod) => number): SbaTableRow => ({
    cells: [label, ...each((p) => ifBooks(p, () => pct(ratio(fn(p), books[p.key].revenue)))), changeCell(marginOf(fn), 'points')],
  });
  const fyChangeHeader = trend ? `${trend.from.label} to ${trend.to.label}` : 'Change';
  const incomeSummary: SbaTable = {
    id: 'table-income-summary',
    title: 'Table 5. Income statement summary',
    columns: ['Line item', ...periodHeaders, fyChangeHeader],
    numeric: [...numericPeriodColumns, periods.length + 1],
    rows: [
      incomeLine('Net revenue', (p) => books[p.key].revenue),
      incomeLine('Cost of goods sold', (p) => books[p.key].cogs),
      incomeLine('Gross profit', (p) => books[p.key].grossProfit, 'subtotal'),
      marginLine('Gross margin', (p) => books[p.key].grossProfit),
      incomeLine('Payroll', (p) => books[p.key].payroll),
      incomeLine('Rent', (p) => books[p.key].rent),
      incomeLine('Other operating expenses', otherOpex),
      incomeLine('Reported EBITDA', ebitdaFor, 'subtotal'),
      marginLine('EBITDA margin', ebitdaFor),
      incomeLine('Interest expense', (p) => books[p.key].interest),
      incomeLine('Depreciation and amortization', (p) => books[p.key].depreciationAmortization),
      incomeLine('Net income', netIncomeFor, 'total'),
    ],
  };

  const periodEnd = (p: SbaPeriod) => p.months[p.months.length - 1];
  const balanceAt = (p: SbaPeriod) => {
    const row = bookMonths[periodEnd(p)];
    return row && (row.totalAssets || row.totalLiabilities || row.equity) ? row : null;
  };
  const bsCompare = !!balanceAt(fyPrior) && !!balanceAt(fyLatest) && !!balanceAt(ttm);
  const netWorkingCapital = (b: SbaBookMonth) => round2(b.currentAssets - b.currentLiabilities);
  const currentRatioOf = (b: SbaBookMonth) => (b.currentLiabilities > 0 ? b.currentAssets / b.currentLiabilities : null);
  const debtToEbitda = (p: SbaPeriod, b: SbaBookMonth) => (books[p.key].complete && ebitdaFor(p) > 0 ? b.debt / ebitdaFor(p) : null);
  const times = (value: number | null) => (value === null ? NONE : `${value.toFixed(2)}x`);
  const balanceLine = (label: string, fn: (b: SbaBookMonth) => number, tone?: SbaTableRow['tone']): SbaTableRow => ({
    tone,
    cells: [
      label,
      ...each((p) => {
        const b = balanceAt(p);
        return b ? money(fn(b)) : OPEN;
      }),
      bsCompare ? signedMoney(fn(balanceAt(ttm)!) - fn(balanceAt(fyPrior)!)) : NONE,
    ],
  });
  const balanceSummary: SbaTable = {
    id: 'table-balance-summary',
    title: 'Table 6. Balance sheet summary at period end',
    columns: ['Line item', ...periods.map((p) => monthLabel(periodEnd(p))), `${monthLabel(periodEnd(fyPrior))} to ${monthLabel(ttmEnd)}`],
    numeric: [...numericPeriodColumns, periods.length + 1],
    rows: [
      balanceLine('Cash', (b) => b.cash),
      balanceLine('Accounts receivable', (b) => b.receivables),
      balanceLine('Inventory', (b) => b.inventory),
      balanceLine('Total current assets', (b) => b.currentAssets, 'subtotal'),
      balanceLine('Total assets', (b) => b.totalAssets, 'total'),
      balanceLine('Accounts payable', (b) => b.payables),
      balanceLine('Total current liabilities', (b) => b.currentLiabilities, 'subtotal'),
      balanceLine('Lines of credit and long-term debt', (b) => b.debt),
      balanceLine('Total liabilities', (b) => b.totalLiabilities, 'subtotal'),
      balanceLine('Total equity', (b) => b.equity, 'total'),
      balanceLine('Net working capital', netWorkingCapital),
      {
        cells: [
          'Current ratio',
          ...each((p) => {
            const b = balanceAt(p);
            return b ? times(currentRatioOf(b)) : OPEN;
          }),
          NONE,
        ],
      },
      {
        cells: [
          'Debt to reported EBITDA',
          ...each((p) => {
            const b = balanceAt(p);
            return b ? times(debtToEbitda(p, b)) : OPEN;
          }),
          NONE,
        ],
      },
    ],
  };

  const financialDiscussion: SbaParagraph[] = [];
  {
    const latestFull = [ttm, fyLatest, fyPrior].find((p) => books[p.key].complete) ?? null;
    if (trend) {
      const { from, to } = trend;
      const a = books[from.key];
      const b = books[to.key];
      const diff = b.revenue - a.revenue;
      let text = `Net revenue ${diff >= 0 ? 'grew' : 'declined'} from ${money(a.revenue)} in ${from.label} to ${money(b.revenue)} ${inPeriod(to)}, ${
        diff >= 0 ? 'an increase' : 'a decrease'
      } of ${money(Math.abs(diff))}${a.revenue ? ` (${pct(ratio(Math.abs(diff), a.revenue))})` : ''}.`;
      if (to.kind === 'FY' && books[ttm.key].complete) {
        const t = books[ttm.key];
        const runDiff = t.revenue - b.revenue;
        text += ` Revenue for the twelve months ended ${longMonth(ttmEnd)} was ${money(t.revenue)}, ${money(Math.abs(runDiff))} ${runDiff >= 0 ? 'above' : 'below'} ${fyLatest.label}, ${
          (runDiff >= 0) === (diff >= 0) ? `so the ${diff >= 0 ? 'growth' : 'decline'} has continued into the current year` : `reversing the ${diff >= 0 ? 'growth' : 'decline'} of the prior year`
        }.`;
      }
      financialDiscussion.push({ heading: 'Revenue trend', text });

      const costLines: Array<[string, (p: SbaPeriod) => number]> = [
        ['cost of goods sold', (p) => books[p.key].cogs],
        ['payroll', (p) => books[p.key].payroll],
        ['rent', (p) => books[p.key].rent],
        ['other operating expenses', otherOpex],
      ];
      const share = (fn: (p: SbaPeriod) => number, p: SbaPeriod) => ratio(fn(p), books[p.key].revenue) ?? 0;
      const moves = costLines
        .map(([label, fn]) => ({ label, from: share(fn, from), to: share(fn, to) }))
        .sort((x, y) => Math.abs(y.to - y.from) - Math.abs(x.to - x.from));
      const describe = (m: (typeof moves)[number]) =>
        `${m.label} ${marginChange(m.from, m.to) === 'held' ? `held at ${pct(m.to)}` : `${m.to > m.from ? 'rose' : 'fell'} from ${pct(m.from)} to ${pct(m.to)}`} of revenue`;
      const ebitdaMove = marginChange(share(ebitdaFor, from), share(ebitdaFor, to));
      let costText = `From ${from.label} to ${to.kind === 'TTM' ? 'the TTM' : to.label}, ${describe(moves[0])}, the largest change in the cost structure`;
      const rest = moves.slice(1).filter((m) => marginChange(m.from, m.to) !== 'held');
      costText += rest.length ? `; ${joinAnd(rest.map(describe))}.` : ', while the other cost lines held steady.';
      costText +=
        ebitdaMove === 'held'
          ? ` The EBITDA margin held at ${pct(share(ebitdaFor, to))}.`
          : ` Together these moved the EBITDA margin ${ebitdaMove} from ${pct(share(ebitdaFor, from))} to ${pct(share(ebitdaFor, to))}.`;
      financialDiscussion.push({ heading: 'Cost structure', text: costText });
    }
    if (latestFull) {
      const p = latestFull;
      const label = p.kind === 'TTM' ? 'the TTM' : p.label;
      const below = [
        Math.abs(books[p.key].interest) >= 0.5 ? `interest expense of ${money(books[p.key].interest)}` : null,
        Math.abs(books[p.key].depreciationAmortization) >= 0.5 ? `depreciation and amortization of ${money(books[p.key].depreciationAmortization)}` : null,
        Math.abs(earn(p)?.incomeTaxes ?? 0) >= 0.5 ? `income taxes of ${money(earn(p)!.incomeTaxes)}` : null,
      ].filter((part): part is string => !!part);
      let text = `Net income for ${label} was ${money(netIncomeFor(p))}${below.length ? ` after ${joinAnd(below)}` : ''}.`;
      const compareFrom = trend && trend.from !== p ? trend.from : null;
      if (compareFrom) {
        const diff = netIncomeFor(p) - netIncomeFor(compareFrom);
        text += ` That is ${money(Math.abs(diff))} ${diff >= 0 ? 'more' : 'less'} than the ${money(netIncomeFor(compareFrom))} earned in ${compareFrom.label}.`;
      }
      financialDiscussion.push({ heading: 'Net income', text });
    }
    const end = balanceAt(ttm);
    const start = balanceAt(fyPrior);
    if (end) {
      const ratioNow = currentRatioOf(end);
      let text = `At ${longMonth(ttmEnd)} the company held ${money(end.cash)} of cash, and net working capital was ${money(netWorkingCapital(end))}`;
      text += ratioNow !== null ? `, a ${ratioNow.toFixed(2)}x current ratio.` : '.';
      if (start) {
        const cashDiff = end.cash - start.cash;
        const nwcDiff = netWorkingCapital(end) - netWorkingCapital(start);
        text += ` Since ${longMonth(periodEnd(fyPrior))}, cash has ${cashDiff >= 0 ? 'increased' : 'decreased'} ${money(Math.abs(cashDiff))} and net working capital has ${
          nwcDiff >= 0 ? 'increased' : 'decreased'
        } ${money(Math.abs(nwcDiff))}.`;
        const arDiff = end.receivables - start.receivables;
        const invDiff = end.inventory - start.inventory;
        const apDiff = end.payables - start.payables;
        const drivers = [
          Math.abs(arDiff) >= 0.5 ? `receivables ${arDiff >= 0 ? 'up' : 'down'} ${money(Math.abs(arDiff))}` : null,
          Math.abs(invDiff) >= 0.5 ? `inventory ${invDiff >= 0 ? 'up' : 'down'} ${money(Math.abs(invDiff))}` : null,
          Math.abs(apDiff) >= 0.5 ? `payables ${apDiff >= 0 ? 'up' : 'down'} ${money(Math.abs(apDiff))}` : null,
        ].filter((part): part is string => !!part);
        if (drivers.length) text += ` The operating accounts moved with ${joinAnd(drivers)}.`;
      }
      financialDiscussion.push({ heading: 'Liquidity and working capital', text });

      const leverage = debtToEbitda(ttm, end);
      let leverageText =
        end.debt >= 0.5
          ? `Lines of credit and long-term debt total ${money(end.debt)}${leverage !== null ? `, ${leverage.toFixed(2)} times TTM reported EBITDA` : ''}.`
          : 'The balance sheet carries no lines of credit or long-term debt.';
      leverageText +=
        end.equity < 0
          ? ` Total liabilities of ${money(end.totalLiabilities)} exceed total assets of ${money(end.totalAssets)}, leaving negative equity of ${money(end.equity)}.`
          : ` Total assets of ${money(end.totalAssets)} are funded by ${money(end.totalLiabilities)} of liabilities and ${money(end.equity)} of equity.`;
      if (start) {
        const eqDiff = end.equity - start.equity;
        leverageText += ` Equity has ${eqDiff >= 0 ? 'increased' : 'decreased'} ${money(Math.abs(eqDiff))} since ${longMonth(periodEnd(fyPrior))}.`;
      }
      leverageText += ' Debt to be refinanced or assumed in the transaction should be confirmed against the sources and uses.';
      financialDiscussion.push({ heading: 'Leverage and equity', text: leverageText });
    }
  }

  const incomeFindings: string[] = [];
  {
    const missing = [fyPrior, fyLatest].filter((p) => !books[p.key].complete).map((p) => p.label);
    if (missing.length) {
      incomeFindings.push(
        `${joinAnd(missing)} books are incomplete${trend ? `, so trends are measured from ${trend.from.label} to ${trend.to.kind === 'TTM' ? 'the TTM' : trend.to.label}` : ''}.`,
      );
    }
    if (trend) {
      const { from, to } = trend;
      const toLabel = to.kind === 'TTM' ? 'the TTM' : to.label;
      const growth = (fn: (p: SbaPeriod) => number) => ratio(fn(to) - fn(from), fn(from));
      const share = (fn: (p: SbaPeriod) => number, p: SbaPeriod) => ratio(fn(p), books[p.key].revenue) ?? 0;
      const revenueGrowth = growth((p) => books[p.key].revenue);
      if (revenueGrowth !== null) {
        incomeFindings.push(`Net revenue ${revenueGrowth >= 0 ? 'grew' : 'declined'} ${pct(Math.abs(revenueGrowth))} from ${from.label} to ${toLabel}.`);
      }
      const gmFrom = share((p) => books[p.key].grossProfit, from);
      const gmTo = share((p) => books[p.key].grossProfit, to);
      const cogsGrowth = growth((p) => books[p.key].cogs);
      if (Math.abs(gmTo - gmFrom) >= 1) {
        incomeFindings.push(
          `Gross margin ${gmTo < gmFrom ? 'compressed' : 'expanded'} ${Math.abs(gmTo - gmFrom).toFixed(1)} points to ${pct(gmTo)}` +
            (cogsGrowth !== null && revenueGrowth !== null
              ? `, as cost of goods sold ${cogsGrowth >= 0 ? 'grew' : 'fell'} ${pct(Math.abs(cogsGrowth))} against revenue ${revenueGrowth >= 0 ? 'growth' : 'decline'} of ${pct(Math.abs(revenueGrowth))}.`
              : '.') +
            (gmTo < gmFrom ? ' Pricing, product mix and purchasing costs should be confirmed with management.' : ''),
        );
      }
      const expenseLines: Array<[string, (p: SbaPeriod) => number]> = [
        ['Payroll', (p) => books[p.key].payroll],
        ['Rent', (p) => books[p.key].rent],
        ['Other operating expenses', otherOpex],
      ];
      for (const [label, fn] of expenseLines) {
        const shift = share(fn, to) - share(fn, from);
        if (Math.abs(shift) < 1) continue;
        const lineGrowth = growth(fn);
        incomeFindings.push(
          `${label} ${
            lineGrowth === null
              ? 'changed'
              : Math.abs(lineGrowth) < 2
                ? `was nearly flat (${lineGrowth >= 0 ? '+' : '−'}${pct(Math.abs(lineGrowth))})`
                : `${lineGrowth >= 0 ? 'grew' : 'fell'} ${pct(Math.abs(lineGrowth))}`
          }${revenueGrowth !== null ? ` against revenue ${revenueGrowth >= 0 ? 'growth' : 'decline'} of ${pct(Math.abs(revenueGrowth))}` : ''}, moving from ${pct(share(fn, from))} to ${pct(share(fn, to))} of revenue.` +
            (shift < 0 && label === 'Payroll'
              ? ' Staffing levels and any unpaid owner labor should be confirmed as sustainable after closing.'
              : shift > 0
                ? ' The cause of the increase should be confirmed as recurring or non-recurring.'
                : ''),
        );
      }
      const ebitdaGrowth = growth(ebitdaFor);
      if (ebitdaGrowth !== null) {
        incomeFindings.push(
          `Reported EBITDA ${ebitdaGrowth >= 0 ? 'increased' : 'decreased'} ${pct(Math.abs(ebitdaGrowth))} to ${money(ebitdaFor(to))}, a ${pct(share(ebitdaFor, to))} margin against ${pct(share(ebitdaFor, from))} in ${from.label}.`,
        );
      }
      const netGrowth = growth(netIncomeFor);
      if (netGrowth !== null) incomeFindings.push(`Net income ${netGrowth >= 0 ? 'increased' : 'decreased'} ${pct(Math.abs(netGrowth))} to ${money(netIncomeFor(to))}.`);
    }
    const latest = [ttm, fyLatest].find((p) => books[p.key].complete);
    const end = balanceAt(ttm);
    if (latest && end) {
      const label = latest.kind === 'TTM' ? 'the TTM' : latest.label;
      if (books[latest.key].interest >= 0.5 && end.debt < 0.5) {
        incomeFindings.push(
          `Interest expense of ${money(books[latest.key].interest)} is recorded for ${label}, but the balance sheet carries no lines of credit or long-term debt. The source of the interest should be identified before the debt service is evaluated.`,
        );
      }
      const fixedAssets = end.totalAssets - end.currentAssets;
      if (Math.abs(books[latest.key].depreciationAmortization) < 0.5 && fixedAssets >= 1000) {
        incomeFindings.push(
          `No depreciation or amortization is recorded for ${label} against ${money(fixedAssets)} of non-current assets, so reported EBITDA and net income are not on the same basis as companies that depreciate their assets.`,
        );
      }
    }
  }

  const balanceFindings: string[] = [];
  {
    const end = balanceAt(ttm);
    const start = balanceAt(fyPrior) ?? balanceAt(fyLatest);
    const startLabel = start ? longMonth(periodEnd(balanceAt(fyPrior) ? fyPrior : fyLatest)) : '';
    if (end) {
      const gap = end.totalAssets - end.totalLiabilities - end.equity;
      if (Math.abs(gap) >= 1) {
        balanceFindings.push(
          `Total assets of ${money(end.totalAssets)} do not equal total liabilities of ${money(end.totalLiabilities)} plus equity of ${money(end.equity)}, a difference of ${money(Math.abs(gap))}. The balance sheet should be reconciled before its figures are relied on.`,
        );
      }
      if (start) {
        const cashDiff = end.cash - start.cash;
        if (Math.abs(cashDiff) >= 0.5) {
          balanceFindings.push(`Cash ${cashDiff >= 0 ? 'increased' : 'decreased'} from ${money(start.cash)} at ${startLabel} to ${money(end.cash)}.`);
        }
        const invGrowth = ratio(end.inventory - start.inventory, start.inventory);
        const revenueGrowth = trend ? ratio(books[trend.to.key].revenue - books[trend.from.key].revenue, books[trend.from.key].revenue) : null;
        if (invGrowth !== null && Math.abs(end.inventory - start.inventory) >= 0.5) {
          const outpaces = revenueGrowth !== null && invGrowth - revenueGrowth >= 10;
          balanceFindings.push(
            `Inventory ${invGrowth >= 0 ? 'grew' : 'fell'} from ${money(start.inventory)} at ${startLabel} to ${money(end.inventory)}` +
              (outpaces
                ? `, well ahead of revenue growth of ${pct(revenueGrowth)}. The count, valuation and any slow-moving stock should be confirmed.`
                : '.'),
          );
        }
        const nwcDiff = netWorkingCapital(end) - netWorkingCapital(start);
        const ratioNow = currentRatioOf(end);
        const ratioThen = currentRatioOf(start);
        balanceFindings.push(
          `Net working capital ${nwcDiff >= 0 ? 'increased' : 'decreased'} ${money(Math.abs(nwcDiff))} to ${money(netWorkingCapital(end))}` +
            (ratioNow !== null && ratioThen !== null ? `, and the current ratio moved from ${ratioThen.toFixed(2)}x to ${ratioNow.toFixed(2)}x.` : '.'),
        );
      }
      const leverage = debtToEbitda(ttm, end);
      balanceFindings.push(
        end.debt >= 0.5
          ? `Lines of credit and long-term debt total ${money(end.debt)}${leverage !== null ? `, ${leverage.toFixed(2)} times TTM reported EBITDA` : ''}.`
          : 'The balance sheet carries no lines of credit or long-term debt.',
      );
      if (end.equity < 0) balanceFindings.push(`Equity is negative at ${money(end.equity)}.`);
    }
  }
  // ---------- 3. Management discussion and analysis ----------
  const mdaNarrative: SbaNarrative[] = [];
  {
    const text = (value: string): BusinessOverviewNarrativeSegment => ({ type: 'paragraph', text: value });
    const item = (value: string): BusinessOverviewNarrativeSegment => ({ type: 'bullet', text: value });
    const bench = input.industryBenchmarks;
    const full = periods.filter((p) => books[p.key].complete);
    const missing = periods.filter((p) => !books[p.key].complete);
    const name = (p: SbaPeriod) => (p.kind === 'TTM' ? `the twelve months ended ${longMonth(ttmEnd)}` : p.label);
    const short = (p: SbaPeriod) => (p.kind === 'TTM' ? 'the TTM' : p.label);
    const share = (value: number, p: SbaPeriod) => ratio(value, books[p.key].revenue) ?? 0;
    const growth = (from: number, to: number) => ratio(to - from, from);
    const costs = (p: SbaPeriod) => books[p.key].revenue - netIncomeFor(p);
    const grows = (value: number | null, up = 'grew', down = 'declined') => (value === null ? 'changed' : `${value >= 0 ? up : down} ${pct(Math.abs(value))}`);
    const strengths: string[] = [];
    const concerns: string[] = [];

    // Overview
    const overview: BusinessOverviewNarrativeSegment[] = [
      text(`This discussion covers the three periods presented in this report: ${joinAnd(periods.map((p) => p.label))}. It explains how results, financial position and cash flow changed across those periods.`),
    ];
    if (full.length) {
      const list = (fn: (p: SbaPeriod) => number) => joinAnd(full.map((p) => `${money(fn(p))} ${p.kind === 'TTM' ? 'for the TTM' : `in ${p.label}`}`));
      overview.push(
        text(
          `Net revenue was ${list((p) => books[p.key].revenue)}. Reported EBITDA was ${list(ebitdaFor)}, and net income was ${list(netIncomeFor)}.`,
        ),
      );
    }
    if (missing.length) {
      overview.push(
        text(
          `The books for ${joinAnd(missing.map((p) => p.label))} are incomplete, so ${missing.length === 1 ? 'that period is' : 'those periods are'} not compared for results of operations; ${
            missing.length === 1 ? 'its' : 'their'
          } period-end balance sheet is used where available.`,
        ),
      );
      concerns.push(`Books for ${joinAnd(missing.map((p) => p.label))} are incomplete, which limits the trend analysis to ${full.length} period${full.length === 1 ? '' : 's'}.`);
    }
    mdaNarrative.push({ heading: 'Overview', segments: overview });

    // Results of operations
    const results: BusinessOverviewNarrativeSegment[] = [];
    for (let i = 1; i < full.length; i += 1) {
      const a = full[i - 1];
      const b = full[i];
      const revenueGrowth = growth(books[a.key].revenue, books[b.key].revenue);
      const costGrowth = growth(costs(a), costs(b));
      const netFrom = share(netIncomeFor(a), a);
      const netTo = share(netIncomeFor(b), b);
      let sentence = `From ${a.label} to ${short(b)}, net revenue ${grows(revenueGrowth)} while total costs and expenses ${grows(costGrowth)}`;
      if (revenueGrowth !== null && costGrowth !== null) {
        sentence +=
          costGrowth < revenueGrowth
            ? ', so costs grew more slowly than revenue'
            : costGrowth > revenueGrowth + 5
              ? ', so costs outpaced revenue'
              : ', broadly in line with revenue';
      }
      sentence += ` and the net margin ${marginChange(netFrom, netTo) === 'held' ? `held at ${pct(netTo)}` : `${netTo > netFrom ? 'improved' : 'narrowed'} from ${pct(netFrom)} to ${pct(netTo)}`}.`;
      results.push(text(sentence));
      if (revenueGrowth !== null && revenueGrowth >= 5) strengths.push(`Net revenue grew ${pct(revenueGrowth)} from ${a.label} to ${short(b)}.`);
      if (revenueGrowth !== null && revenueGrowth < 0) concerns.push(`Net revenue declined ${pct(Math.abs(revenueGrowth))} from ${a.label} to ${short(b)}.`);
      if (revenueGrowth !== null && costGrowth !== null && costGrowth > revenueGrowth + 5) {
        concerns.push(`Total costs and expenses grew ${pct(costGrowth)} against revenue growth of ${pct(revenueGrowth)} from ${a.label} to ${short(b)}.`);
      }
      const gmFrom = share(books[a.key].grossProfit, a);
      const gmTo = share(books[b.key].grossProfit, b);
      if (gmTo - gmFrom <= -1) concerns.push(`Gross margin narrowed ${(gmFrom - gmTo).toFixed(1)} points to ${pct(gmTo)} from ${a.label} to ${short(b)}.`);
      const emFrom = share(ebitdaFor(a), a);
      const emTo = share(ebitdaFor(b), b);
      if (emTo - emFrom >= 1) strengths.push(`The EBITDA margin widened from ${pct(emFrom)} to ${pct(emTo)} from ${a.label} to ${short(b)}.`);
    }
    if (full.length) {
      const margins = (label: string, fn: (p: SbaPeriod) => number, benchKey: string) => {
        const values = joinAnd(full.map((p) => `${pct(share(fn(p), p))} ${p.kind === 'TTM' ? 'for the TTM' : `in ${p.label}`}`));
        const industry = bench[benchKey];
        return `${label} was ${values}${industry !== undefined ? `, against an industry benchmark of ${pct(industry)}` : ''}.`;
      };
      results.push(text(`${margins('Gross margin', (p) => books[p.key].grossProfit, 'Gross Profit')} ${margins('The EBITDA margin', ebitdaFor, 'EBITDA/Revenue')}`));
    } else {
      results.push(text('No period has complete books, so results of operations cannot be compared.'));
    }
    mdaNarrative.push({ heading: 'Results of operations', segments: results });

    // Financial ratios
    const latestPeriod = periods[periods.length - 1];
    type RatioRow = { label: string; key?: string; digits: number; unit: 'x' | 'days' | '%'; higherIsBetter?: boolean; value: (p: SbaPeriod, b: SbaBookMonth) => number | null };
    const days = (part: number, flow: number, p: SbaPeriod) => (books[p.key].complete && flow > 0 ? (part / flow) * 365 : null);
    const ratioRows: RatioRow[] = [
      { label: 'Current ratio', key: 'Current Ratio', digits: 2, unit: 'x', higherIsBetter: true, value: (_p, b) => currentRatioOf(b) },
      {
        label: 'Quick ratio',
        key: 'Quick Ratio',
        digits: 2,
        unit: 'x',
        higherIsBetter: true,
        value: (_p, b) => (b.currentLiabilities > 0 ? (b.currentAssets - b.inventory) / b.currentLiabilities : null),
      },
      { label: 'Total liabilities to equity', digits: 2, unit: 'x', value: (_p, b) => (b.equity > 0 ? b.totalLiabilities / b.equity : null) },
      { label: "Days' receivables", key: "Days' Receivables", digits: 0, unit: 'days', higherIsBetter: false, value: (p, b) => days(b.receivables, books[p.key].revenue, p) },
      { label: "Days' inventory", key: "Days' Inventory", digits: 0, unit: 'days', higherIsBetter: false, value: (p, b) => days(b.inventory, books[p.key].cogs, p) },
      { label: "Days' payables", key: "Days' Payables", digits: 0, unit: 'days', value: (p, b) => days(b.payables, books[p.key].cogs, p) },
      {
        label: 'Interest coverage (EBIT / interest)',
        key: 'Interest Coverage',
        digits: 1,
        unit: 'x',
        higherIsBetter: true,
        value: (p) => (books[p.key].complete && books[p.key].interest > 0 ? (netIncomeFor(p) + books[p.key].interest) / books[p.key].interest : null),
      },
      { label: 'Return on assets', digits: 1, unit: '%', value: (p, b) => (books[p.key].complete && b.totalAssets > 0 ? (netIncomeFor(p) / b.totalAssets) * 100 : null) },
      { label: 'Return on equity', digits: 1, unit: '%', value: (p, b) => (books[p.key].complete && b.equity > 0 ? (netIncomeFor(p) / b.equity) * 100 : null) },
    ];
    const show = (row: RatioRow, value: number | null | undefined) =>
      value === null || value === undefined ? NONE : row.unit === '%' ? pct(value, row.digits) : `${value.toFixed(row.digits)}${row.unit === 'x' ? 'x' : ' days'}`;
    const grid: string[][] = [
      ['Ratio', ...periods.map((p) => `${monthLabel(periodEnd(p))}`), 'Industry benchmark'],
      ...ratioRows.map((row) => [
        row.label,
        ...periods.map((p) => {
          const b = balanceAt(p);
          return b ? show(row, row.value(p, b)) : NONE;
        }),
        row.key && bench[row.key] !== undefined ? show(row, bench[row.key]) : NONE,
      ]),
    ];
    const ratioComments: string[] = [];
    const endBalance = balanceAt(latestPeriod);
    if (endBalance) {
      for (const row of ratioRows) {
        if (!row.key || row.higherIsBetter === undefined || bench[row.key] === undefined || bench[row.key] === 0) continue;
        const actual = row.value(latestPeriod, endBalance);
        if (actual === null || actual === 0) continue;
        const diff = (actual / bench[row.key] - 1) * 100;
        if (Math.abs(diff) < 20) continue;
        const favorable = row.higherIsBetter ? diff > 0 : diff < 0;
        ratioComments.push(
          `${capitalize(row.label.replace(/ \(.*\)$/, ''))} of ${show(row, actual)} is ${Math.abs(diff).toFixed(0)}% ${diff > 0 ? 'above' : 'below'} the industry benchmark of ${show(row, bench[row.key])}, ${
            favorable ? 'a favorable result' : 'which warrants attention'
          }.`,
        );
        (favorable ? strengths : concerns).push(
          `${capitalize(row.label.replace(/ \(.*\)$/, ''))} of ${show(row, actual)} is ${diff > 0 ? 'above' : 'below'} the industry benchmark of ${show(row, bench[row.key])}.`,
        );
      }
    }
    mdaNarrative.push({
      heading: 'Financial ratios',
      segments: [
        text(
          `The ratios below are measured at each period end${Object.keys(bench).length ? ' and compared with industry benchmarks for companies of similar asset size in the same industry' : ''}. Activity ratios use the full period's revenue or cost of goods sold, so they are not shown for periods with incomplete books.`,
        ),
        { type: 'table', rows: grid },
        ...(ratioComments.length
          ? [text(ratioComments.join(' '))]
          : Object.keys(bench).length
            ? [text('The latest ratios are within 20% of the industry benchmarks.')]
            : []),
      ],
    });

    // Liquidity and working capital
    const liquidity: BusinessOverviewNarrativeSegment[] = [];
    const ends = periods.map((p) => ({ p, b: balanceAt(p) })).filter((e): e is { p: SbaPeriod; b: SbaBookMonth } => !!e.b);
    if (ends.length) {
      liquidity.push(
        text(
          `Net working capital was ${joinAnd(ends.map(({ p, b }) => `${money(netWorkingCapital(b))} at ${longMonth(periodEnd(p))}`))}, and cash was ${joinAnd(
            ends.map(({ b }) => money(b.cash)),
          )} at the same dates.`,
        ),
      );
      const first = ends[0];
      const last = ends[ends.length - 1];
      if (first !== last) {
        const moved = (label: string, from: number, to: number) =>
          Math.abs(to - from) >= 0.5 ? `${label} ${to >= from ? 'rose' : 'fell'} from ${money(from)} to ${money(to)}` : null;
        const parts = [
          moved('inventory', first.b.inventory, last.b.inventory),
          moved('receivables', first.b.receivables, last.b.receivables),
          moved('payables', first.b.payables, last.b.payables),
        ].filter((part): part is string => !!part);
        if (parts.length) liquidity.push(text(`Between ${longMonth(periodEnd(first.p))} and ${longMonth(periodEnd(last.p))}, ${joinAnd(parts)}.`));
      }
      const gap = last.b.totalAssets - last.b.totalLiabilities - last.b.equity;
      if (last.b.totalAssets > 0 && Math.abs(gap) / last.b.totalAssets >= 0.01) {
        liquidity.push(
          text(
            `At ${longMonth(periodEnd(last.p))}, total assets differ from liabilities plus equity by ${money(Math.abs(gap))}, so balance sheet ratios should be read with care until the balance sheet is reconciled.`,
          ),
        );
        concerns.push(`The balance sheet at ${longMonth(periodEnd(last.p))} does not balance by ${money(Math.abs(gap))}.`);
      }
      if (last.b.debt < 0.5) strengths.push('The balance sheet carries no lines of credit or long-term debt.');
    } else {
      liquidity.push(text('No period-end balance sheet is available.'));
    }
    mdaNarrative.push({ heading: 'Liquidity and working capital', segments: liquidity });

    // Cash flow
    const cashFlow: BusinessOverviewNarrativeSegment[] = [];
    const series = new Map((input.quality?.cashFlowSeries ?? []).map((row) => [row.month.slice(0, 7), row]));
    for (const p of full) {
      const rows = p.months.map((m) => series.get(m));
      if (rows.some((row) => !row)) continue;
      const sum = (fn: (row: NonNullable<(typeof rows)[number]>) => number) => rows.reduce((total, row) => total + fn(row!), 0);
      const ocf = sum((row) => row.operatingCashFlow);
      const capex = sum((row) => Math.max(0, row.capex));
      const fcf = sum((row) => row.freeCashFlow);
      const ebitda = ebitdaFor(p);
      let sentence = `In ${name(p)}, operations ${ocf >= 0 ? 'generated' : 'used'} ${money(Math.abs(ocf))} of cash${ebitda > 0 ? ` (${pct(ratio(ocf, ebitda))} of reported EBITDA)` : ''}. Capital spending was ${money(capex)}, leaving free cash flow of ${money(fcf)}.`;
      const start = bookMonths[shiftYearMonth(p.months[0], -1)];
      const end = balanceAt(p);
      if (start && end) {
        const cashDiff = end.cash - start.cash;
        sentence += ` Cash ${cashDiff >= 0 ? 'increased' : 'decreased'} ${money(Math.abs(cashDiff))} over the period.`;
      }
      cashFlow.push(text(sentence));
      if (ocf < 0) concerns.push(`Operations used ${money(Math.abs(ocf))} of cash in ${name(p)}.`);
    }
    const ocfAll = full.length > 0 && cashFlow.length === full.length;
    if (!cashFlow.length) cashFlow.push(text('Monthly cash flow is not available for a period with complete books.'));
    else if (ocfAll && !concerns.some((c) => c.startsWith('Operations used'))) strengths.push(`Operations generated positive cash flow in every period with complete books.`);
    cashFlow.push(text('Operating cash flow is net income plus depreciation and amortization, adjusted for changes in receivables, inventory and payables, as in Table 10.'));
    mdaNarrative.push({ heading: 'Cash flow', segments: cashFlow });

    mdaNarrative.push({
      heading: 'Key strengths',
      segments: strengths.length ? strengths.map(item) : [text('No measure stands out as a strength across the periods presented.')],
    });
    mdaNarrative.push({
      heading: 'Areas requiring attention',
      segments: concerns.length ? concerns.map(item) : [text('No measure stands out as a concern across the periods presented.')],
    });
  }

  const discussionOf = (table: SbaTable) => `Discussion of ${table.title.replace(/^Table \d+\.\s*/, '')}`;
  const financialHeadings = new Set(['Revenue trend', 'Cost structure', 'Net income']);

  // ---------- 7. Quality indicators ----------
  const quality = input.quality;
  type Flag = { id: string; title: string; triggered: boolean; severity: 'high' | 'medium' | 'low' };
  const BS_ASSESSMENT: Record<BalanceSheetStatus, string> = { healthy: 'Healthy', moderate_risk: 'Moderate risk', high_risk: 'High risk' };
  const assess = (flags: Flag[], id: string) => {
    const flag = flags.find((f) => f.id === id);
    if (!flag) return NONE;
    return BS_ASSESSMENT[!flag.triggered ? 'healthy' : flag.severity === 'high' ? 'high_risk' : 'moderate_risk'];
  };
  const signed = (value: number, digits: number, unit: string) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}${unit}`;
  const qualityColumns = ['Measure', 'Result', 'Benchmark', 'Assessment'];
  const qualityTable = (id: string, title: string, rows: string[][]): SbaTable => ({
    id,
    title,
    newPage: true,
    columns: qualityColumns,
    numeric: [1],
    nowrap: [2, 3],
    rows: rows.map((cells) => ({ cells })),
  });
  const noQuality = [['Quality page results', NONE, NONE, NONE]];
  const bench = quality?.benchmarks;
  const rq = quality?.revenue;
  const latestVolatility = rq?.volatilitySeries.filter((r) => r.hasData).at(-1)?.value ?? null;
  const revenueQuality = qualityTable(
    'table-revenue-quality',
    'Table 7. Revenue quality',
    rq && bench
      ? [
          ['Revenue growth vs prior 12 months', pct(rq.revenueGrowth), NONE, NONE],
          ['Top Revenue Bucket % (proxy)', rq.topBucketSharePct === null ? NONE : pct(rq.topBucketSharePct), NONE, NONE],
          ['Revenue-to-Cash Gap (avg 12M)', signed(rq.avgGap12, 1, '%'), `Within ±${bench.dso.gapWarn}%`, assess(rq.flags, 'cash-gap')],
          ['Days sales outstanding', `${rq.currentDso.toFixed(1)} days`, `${bench.dso.min}–${bench.dso.max} days`, BS_ASSESSMENT[rq.currentDso > bench.dso.max ? 'moderate_risk' : 'healthy']],
          ['DSO Trend (12M)', signed(rq.dsoTrend12, 1, ' days'), `Under +${bench.dso.trendWarn} days`, assess(rq.flags, 'dso-spike')],
          ['AR vs Revenue Growth Spread', signed(rq.arRevenueSpread, 1, ' pts'), `Under +${bench.dso.spreadWarn} pts`, assess(rq.flags, 'ar-vs-revenue')],
          [
            'Revenue volatility (12M coefficient of variation)',
            latestVolatility === null ? NONE : latestVolatility.toFixed(3),
            `Under ${bench.dso.volatilityWarn.toFixed(2)}`,
            assess(rq.flags, 'revenue-volatility'),
          ],
        ]
      : noQuality,
  );
  const cq = quality?.customer;
  const customerQuality = qualityTable(
    'table-customer-quality',
    'Table 8. Customer quality',
    cq && bench
      ? cq.hasData
        ? [
            ['Top 1 Customer % (TTM)', pct(cq.top1Pct), `${bench.customerQuality.top1Warn}% or less`, assess(cq.flags, 'top1')],
            ['Top 5 Customers % (TTM)', pct(cq.top5Pct), `${bench.customerQuality.top5Warn}% or less`, assess(cq.flags, 'top5')],
            ['Customer HHI (TTM)', Math.round(cq.hhi).toLocaleString('en-US'), `${bench.customerQuality.hhiWarn.toLocaleString('en-US')} or less`, assess(cq.flags, 'hhi')],
            ['Active Customers (TTM)', cq.customerCount.toLocaleString('en-US'), NONE, NONE],
            ['Customer revenue (TTM)', money(cq.totalTtmRevenue), NONE, NONE],
          ]
        : [['Customer-level revenue', NONE, NONE, 'Not available']]
      : noQuality,
  );
  const wq = quality?.workingCapital;
  const wcLatest = quality?.workingCapitalLatest;
  const workingCapitalQuality = qualityTable(
    'table-working-capital-quality',
    'Table 9. Working capital',
    wq && bench
      ? [
          ['Current Operating WC', money(wq.currentWc), NONE, NONE],
          ['WC as % of Revenue (avg 12M)', pct(wq.avgWcIntensity12), `${bench.workingCapital.wcIntensityWarn}% or less`, assess(wq.flags, 'wc-intensity')],
          ['DSO / DIO / DPO (latest month)', wcLatest ? `${wcLatest.dso.toFixed(1)} / ${wcLatest.dio.toFixed(1)} / ${wcLatest.dpo.toFixed(1)} days` : NONE, NONE, NONE],
          ['Current CCC', `${wq.currentCcc.toFixed(1)} days`, `${bench.workingCapital.cccWarn} days or less`, assess(wq.flags, 'ccc-level')],
          ['CCC Trend (12M)', signed(wq.cccTrend12, 1, ' days'), `Under +${bench.workingCapital.cccTrendWarn} days`, assess(wq.flags, 'ccc-deterioration')],
        ]
      : noQuality,
  );
  const fq = quality?.cashFlow;
  const cashFlowQuality = qualityTable(
    'table-cash-flow-quality',
    'Table 10. Cash flow quality',
    fq && bench
      ? [
          ['Operating cash flow (TTM)', money(fq.ttmOperatingCashFlow), NONE, NONE],
          ['Cash Conversion % (TTM)', pct(fq.cashConversionPct), `${bench.cashFlow.cashConversionWarn}% or more`, assess(fq.flags, 'cash-conversion-weak')],
          ['Reported CapEx (TTM)', money(fq.ttmReportedCapex), NONE, NONE],
          ['Maintenance CapEx Estimate', money(fq.maintenanceCapexEstimate), NONE, NONE],
          ['CapEx Gap (TTM)', money(fq.capexGap), money(0), assess(fq.flags, 'capex-gap')],
          ['Free cash flow (TTM)', money(fq.fcfTtm), NONE, NONE],
          ['FCF Durability %', pct(fq.fcfDurabilityPct), `${bench.cashFlow.fcfDurabilityWarn}% or more`, assess(fq.flags, 'fcf-weakness')],
          ['Operating cash flow change vs prior TTM', signedMoney(fq.ocfTrend), 'Not declining', assess(fq.flags, 'ocf-deterioration')],
        ]
      : noQuality,
  );
  const bq = quality?.balanceSheet;
  const balanceSheetQuality = qualityTable(
    'table-balance-sheet-quality',
    'Table 11. Balance sheet quality',
    bq ? bq.checks.map((c) => [c.label, c.currentText, c.targetText.replace('>=', '≥').replace('<=', '≤'), BS_ASSESSMENT[c.status]]) : noQuality,
  );

  const qualityDiscussion: SbaParagraph[] = [];
  if (quality && bench) {
    const flagged = (flags: Flag[]) => flags.filter((f) => f.triggered);
    if (rq) {
      const growth = `TTM revenue ${rq.revenueGrowth >= 0 ? 'grew' : 'declined'} ${pct(Math.abs(rq.revenueGrowth))} against the twelve months before`;
      let text =
        rq.currentDso === 0 && rq.arGrowth === 0
          ? `${growth}. The company carries no trade receivables, so sales convert to cash at the point of sale.`
          : `${growth} while receivables ${rq.arGrowth >= 0 ? 'grew' : 'declined'} ${pct(Math.abs(rq.arGrowth))}, a spread of ${signed(rq.arRevenueSpread, 1, ' points')}.` +
            ` Days sales outstanding is ${rq.currentDso.toFixed(1)} days against the ${bench.sectorLabel.toLowerCase()} sector range of ${bench.dso.min} to ${bench.dso.max} days.`;
      const hits = flagged(rq.flags);
      text += hits.length
        ? ` ${capitalize(joinAnd(hits.map((f) => f.title.toLowerCase())))} ${hits.length === 1 ? 'is' : 'are'} flagged against the sector benchmarks.`
        : ' No revenue quality measure is outside the sector benchmarks.';
      qualityDiscussion.push({ heading: 'Revenue quality', text });
    }
    if (cq) {
      let text: string;
      if (!cq.hasData) {
        text = 'Customer-level revenue is not available for the review period, so customer concentration is not measured.';
      } else {
        text = `The largest customer accounts for ${pct(cq.top1Pct)} of TTM customer revenue and the top five for ${pct(cq.top5Pct)}, across ${cq.customerCount.toLocaleString('en-US')} active customers.`;
        const hits = flagged(cq.flags);
        text += hits.length
          ? ` Concentration is above the sector warning level on ${joinAnd(hits.map((f) => (f.id === 'hhi' ? 'the HHI' : f.id === 'top1' ? 'the top customer' : 'the top five customers')))}, so the loss of a major customer would affect earnings materially.`
          : ' Concentration is within sector norms, so no single customer is material to earnings.';
      }
      qualityDiscussion.push({ heading: 'Customer quality', text });
    }
    if (wq) {
      let text = `Operating working capital is ${money(wq.currentWc)}, averaging ${pct(wq.avgWcIntensity12)} of monthly revenue over the last twelve months.`;
      text += ` The cash conversion cycle is ${wq.currentCcc.toFixed(1)} days, ${
        Math.abs(wq.cccTrend12) < 0.05 ? 'unchanged from' : `${wq.cccTrend12 > 0 ? 'longer' : 'shorter'} by ${Math.abs(wq.cccTrend12).toFixed(1)} days than`
      } a year earlier.`;
      if (wcLatest) {
        const parts: Array<[string, number]> = [
          ['receivables', wcLatest.dso],
          ['inventory', wcLatest.dio],
        ];
        const [driver, days] = parts.sort((x, y) => y[1] - x[1])[0];
        if (days > 0) text += ` ${driver === 'inventory' ? 'Inventory' : 'Receivable'} days of ${days.toFixed(1)} are the largest part of the cycle.`;
      }
      text += ` ${wq.cccInterpretation}`;
      qualityDiscussion.push({ heading: 'Working capital', text });
    }
    if (fq) {
      let text = `TTM operating cash flow of ${money(fq.ttmOperatingCashFlow)} is ${pct(fq.cashConversionPct)} of EBITDA${
        fq.cashConversionPct >= bench.cashFlow.cashConversionWarn ? ', meeting' : ', below'
      } the ${bench.cashFlow.cashConversionWarn}% target.`;
      text += ` After estimated maintenance capital spending of ${money(fq.maintenanceCapexEstimate)}, free cash flow durability is ${pct(fq.fcfDurabilityPct)} of EBITDA.`;
      if (fq.capexGap > 0) text += ` Reported capital spending trails the maintenance estimate by ${money(fq.capexGap)}, which a buyer may need to fund after closing.`;
      qualityDiscussion.push({ heading: 'Cash flow quality', text });
    }
    if (bq) qualityDiscussion.push({ heading: 'Balance sheet quality', text: balanceSheetSummary(bq, money) });
  }

  // ---------- Figures ----------
  const NAVY = '#1e3a5f';
  const BLUE = '#1f70c1';
  const SKY = '#63a8e8';
  const GREEN = '#059669';
  const RED = '#dc2626';
  const AMBER = '#d97706';
  const SLATE = '#94a3b8';
  const axisMonth = (month: string) => {
    const [y, m] = month.slice(0, 7).split('-').map(Number);
    return `${MONTH_ABBR[m - 1].replace('.', '')} '${String(y).slice(2)}`;
  };
  const r2 = (n: number) => round2(n);

  const bridgeFigure: SbaFigure | null = (() => {
    const e = earn(ttm);
    if (!books[ttm.key].complete || !e) return null;
    const points: SbaFigure['points'] = [{ label: 'Reported EBITDA', base: 0, total: r2(e.ebitda), up: null, down: null }];
    let running = e.ebitda;
    for (const r of register) {
      const v = r.amounts[ttm.key];
      if (Math.abs(v) < 0.5) continue;
      points.push(
        v >= 0
          ? { label: `${r.id} ${r.label}`, base: r2(running), total: null, up: r2(v), down: null }
          : { label: `${r.id} ${r.label}`, base: r2(running + v), total: null, up: null, down: r2(-v) },
      );
      running += v;
    }
    points.push({ label: 'Normalized EBITDA', base: 0, total: r2(running), up: null, down: null });
    return {
      id: 'figure-ebitda-bridge',
      title: `Reported-to-normalized EBITDA, ${ttm.label}`,
      half: true,
      points,
      series: [
        { key: 'base', label: '', type: 'bar', color: 'transparent', axis: 'left', stack: 'w', hidden: true },
        { key: 'total', label: 'EBITDA', type: 'bar', color: NAVY, axis: 'left', stack: 'w' },
        { key: 'up', label: 'Increase', type: 'bar', color: GREEN, axis: 'left', stack: 'w' },
        { key: 'down', label: 'Decrease', type: 'bar', color: RED, axis: 'left', stack: 'w' },
      ],
      leftFormat: 'money',
    };
  })();

  const monthlyTrendFigure: SbaFigure | null = (() => {
    const months = Array.from({ length: 36 }, (_, i) => shiftYearMonth(ttmEnd, i - 35)).filter((m) => isActiveMonth(bookMonths[m]));
    if (months.length < 2) return null;
    return {
      id: 'figure-monthly-trend',
      title: 'Monthly revenue and EBITDA',
      half: true,
      points: months.map((m) => {
        const b = bookMonths[m];
        return { label: axisMonth(m), revenue: r2(b.revenue), ebitda: r2(b.revenue - b.cogs - b.expense + b.interest + b.depreciationAmortization) };
      }),
      series: [
        { key: 'revenue', label: 'Revenue', type: 'bar', color: SKY, axis: 'left' },
        { key: 'ebitda', label: 'EBITDA', type: 'line', color: NAVY, axis: 'left' },
      ],
      leftFormat: 'money',
    };
  })();

  const arRevenueFigure: SbaFigure | null = (() => {
    const months = Array.from({ length: 36 }, (_, i) => shiftYearMonth(ttmEnd, i - 35)).filter((m) => isActiveMonth(bookMonths[m]));
    if (months.length < 2) return null;
    return {
      id: 'figure-ar-revenue',
      title: 'Revenue and accounts receivable',
      half: true,
      points: months.map((m) => ({ label: axisMonth(m), revenue: r2(bookMonths[m].revenue), ar: r2(bookMonths[m].receivables) })),
      series: [
        { key: 'revenue', label: 'Revenue', type: 'bar', color: SKY, axis: 'left' },
        { key: 'ar', label: 'Accounts receivable', type: 'line', color: NAVY, axis: 'right' },
      ],
      leftFormat: 'money',
      rightFormat: 'money',
    };
  })();

  const costMixFigure: SbaFigure | null = (() => {
    const shown = periods.filter((p) => books[p.key].complete && books[p.key].revenue > 0);
    if (!shown.length) return null;
    const share = (p: SbaPeriod, value: number) => r2(ratio(value, books[p.key].revenue) ?? 0);
    return {
      id: 'figure-cost-structure',
      title: 'Cost structure as a percentage of revenue',
      half: true,
      points: shown.map((p) => ({
        label: p.label,
        cogs: share(p, books[p.key].cogs),
        payroll: share(p, books[p.key].payroll),
        rent: share(p, books[p.key].rent),
        other: share(p, otherOpex(p)),
        ebitda: share(p, ebitdaFor(p)),
      })),
      series: [
        { key: 'cogs', label: 'Cost of goods sold', type: 'bar', color: NAVY, axis: 'left', stack: 'c' },
        { key: 'payroll', label: 'Payroll', type: 'bar', color: BLUE, axis: 'left', stack: 'c' },
        { key: 'rent', label: 'Rent', type: 'bar', color: SKY, axis: 'left', stack: 'c' },
        { key: 'other', label: 'Other operating expenses', type: 'bar', color: SLATE, axis: 'left', stack: 'c' },
        { key: 'ebitda', label: 'EBITDA margin', type: 'bar', color: GREEN, axis: 'left', stack: 'c' },
      ],
      leftFormat: 'percent',
    };
  })();

  const last12 = <T extends { month: string }>(rows: T[] | undefined) => (rows ?? []).slice(-12);
  const workingCapitalFigure: SbaFigure | null = (() => {
    const rows = last12(quality?.workingCapitalSeries);
    if (rows.length < 2) return null;
    return {
      id: 'figure-working-capital',
      title: 'Operating working capital and cash conversion cycle',
      half: true,
      points: rows.map((r) => ({ label: axisMonth(r.month), wc: r2(r.operatingWc), ccc: Math.round(r.ccc * 10) / 10 })),
      series: [
        { key: 'wc', label: 'Operating working capital', type: 'bar', color: SKY, axis: 'left' },
        { key: 'ccc', label: 'Cash conversion cycle (days)', type: 'line', color: NAVY, axis: 'right' },
      ],
      leftFormat: 'money',
      rightFormat: 'days',
    };
  })();
  const cashFlowFigure: SbaFigure | null = (() => {
    const rows = last12(quality?.cashFlowSeries);
    if (rows.length < 2) return null;
    return {
      id: 'figure-cash-flow',
      title: 'Operating cash flow and EBITDA',
      half: true,
      points: rows.map((r) => ({ label: axisMonth(r.month), ocf: r2(r.operatingCashFlow), ebitda: r2(r.ebitda) })),
      series: [
        { key: 'ocf', label: 'Operating cash flow', type: 'bar', color: SKY, axis: 'left' },
        { key: 'ebitda', label: 'EBITDA', type: 'line', color: NAVY, axis: 'left' },
      ],
      leftFormat: 'money',
    };
  })();
  const balanceFigure: SbaFigure | null = (() => {
    const checks = quality?.balanceSheet.checks;
    const current = last12(checks?.find((c) => c.id === 'current-ratio')?.series);
    const equity = new Map((checks?.find((c) => c.id === 'equity-ratio')?.series ?? []).map((r) => [r.month, r.value]));
    if (current.length < 2) return null;
    return {
      id: 'figure-balance-sheet',
      title: 'Current ratio and equity to assets',
      half: true,
      points: current.map((r) => ({ label: axisMonth(r.month), currentRatio: Math.round(r.value * 100) / 100, equity: r2(equity.get(r.month) ?? 0) })),
      series: [
        { key: 'equity', label: 'Equity / assets', type: 'bar', color: SKY, axis: 'right' },
        { key: 'currentRatio', label: 'Current ratio', type: 'line', color: NAVY, axis: 'left' },
      ],
      leftFormat: 'ratio',
      rightFormat: 'percent',
    };
  })();
  const customerFigure: SbaFigure | null = (() => {
    const cqs = quality?.customer;
    if (!cqs?.hasData) return null;
    const top5 = new Map(cqs.top5Series.map((r) => [r.month, r.value]));
    const rows = last12(cqs.top1Series);
    if (rows.length < 2) return null;
    return {
      id: 'figure-customer-concentration',
      title: 'Customer concentration (trailing twelve months)',
      half: true,
      points: rows.map((r) => ({ label: axisMonth(r.month), top1: r2(r.value), top5: r2(top5.get(r.month) ?? 0) })),
      series: [
        { key: 'top5', label: 'Top 5 customers', type: 'bar', color: SKY, axis: 'left' },
        { key: 'top1', label: 'Top customer', type: 'line', color: AMBER, axis: 'left' },
      ],
      leftFormat: 'percent',
    };
  })();
  const present = (figures: Array<SbaFigure | null>) => figures.filter((f): f is SbaFigure => !!f);
  const qualityGroups: Array<{ table: SbaTable; figure: SbaFigure | null; heading: string }> = [
    { table: revenueQuality, figure: arRevenueFigure, heading: 'Revenue quality' },
    { table: customerQuality, figure: customerFigure, heading: 'Customer quality' },
    { table: workingCapitalQuality, figure: workingCapitalFigure, heading: 'Working capital' },
    { table: cashFlowQuality, figure: cashFlowFigure, heading: 'Cash flow quality' },
    { table: balanceSheetQuality, figure: balanceFigure, heading: 'Balance sheet quality' },
  ];

  // ---------- Introduction ----------
  const lenderName = tracker?.lenderName || tracker?.preparedFor || 'the lender';
  const asOf = (() => {
    const [y, m] = ttmEnd.split('-').map(Number);
    return monthDayYear(`${ttmEnd}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`);
  })();
  const para = (text: string): BusinessOverviewNarrativeSegment => ({ type: 'paragraph', text });
  const transactionText = tracker?.transactionType || tracker?.engagementType;
  const introduction: SbaNarrative[] = [
    {
      heading: 'Purpose',
      segments: [
        para(
          `The purpose of our quality of earnings engagement is to provide an objective view of the degree to which the earnings of ${input.company.name} are cash or non-cash, recurring or non-recurring, and predictable, and to provide an adjusted earnings metric, earnings before interest, taxes, depreciation and amortization (EBITDA), based on our findings as of ${asOf}.`,
        ),
        para(
          `A quality of earnings report gives ${lenderName} and the other intended users a clear picture of historical earnings and trends by adjusting reported income and EBITDA for non-recurring and non-operating revenue and expense items. The analysis assists the intended users in determining the sustainability and accuracy of the Company's earnings. The engagement also includes a Cash Proof, which tests reported revenue and expenses against bank deposits and disbursements for the review period.`,
        ),
        para(
          'This report provides a narrative explanation of the evidence, procedures and calculations used to arrive at the adjusted earnings metric, together with our observations. Sufficient information is provided to permit the intended users to understand the data, reasoning and analyses underlying the adjusted earnings metric.',
        ),
        ...(tracker?.preparedUnder ? [para(`The engagement was performed under ${tracker.preparedUnder}.`)] : []),
      ],
    },
    {
      heading: 'Intended Users of the Report and Distribution',
      segments: [
        para(
          `This report was prepared for ${lenderName} for the sole purpose of assisting in its evaluation of ${
            transactionText ? `the proposed ${transactionText.toLowerCase()}` : 'the proposed financing'
          } involving ${input.company.name}${tracker?.proposedBorrower ? `, with ${tracker.proposedBorrower} as the proposed borrower` : ''}${
            tracker?.sbaLoanNumber ? ` (SBA loan number ${tracker.sbaLoanNumber})` : ''
          }.`,
        ),
        para(
          `Distribution of this report is restricted to ${lenderName}, the proposed borrower and the U.S. Small Business Administration. Any other use of this report is unauthorized, and the information it contains should not be relied upon for any other purpose.`,
        ),
      ],
    },
    { heading: 'Definitions', segments: [para('Section 2 includes a glossary of terms that applies to this engagement.')] },
    {
      heading: 'Not an Audit',
      segments: [
        para(
          "A quality of earnings report is different from an audit. The purpose of an audit is to determine whether a company's financial statements present its financial performance and position fairly and in accordance with the applicable accounting standards. The purpose of this engagement is to identify the strengths and weaknesses in the Company's earnings that are likely to be of interest to the lender, the buyer and the seller regarding the ongoing earning power of the business as a going concern. Our procedures provide no audit, review, compilation or other form of assurance.",
        ),
      ],
    },
    {
      heading: 'Assumptions and Limiting Conditions',
      segments: [
        para(
          `The analyses and observations in this report are subject to the assumptions and limiting conditions in Exhibit I, the engagement letter${
            tracker?.engagementLetterDate ? ` dated ${dateOnly(tracker.engagementLetterDate)}` : ''
          } and those stated elsewhere in this report.`,
        ),
      ],
    },
    {
      heading: 'Quality of Earnings Procedure',
      segments: [
        para(
          `We have an established understanding with ${lenderName} to perform a quality of earnings and Cash Proof engagement and to produce this report. Where the available records could not support an amount, the amount is marked "Open" and the limitation is described in the related section.`,
        ),
        para(
          `Our analysis began with the receipt of financial and operating information about the Company, including the general ledger from ${accountingSystemLabel(input.company.accountingSystem)}, bank statements, tax returns and the other documents summarized in Exhibits A and H.`,
        ),
        para(
          "We reviewed this information together with information in the public domain, including the Company's website and the industry sources summarized in Section 1. We also held discussions with the Company's owner and management. These sources, together with the analyses described later in this report, form the basis of our comments on the Company and its industry.",
        ),
        para(
          'We then analyzed this information, calculated adjusted EBITDA and performed the quality of earnings analysis using generally accepted approaches and methods, and tested the books against bank activity through the Cash Proof.',
        ),
      ],
    },
  ];

  // ---------- Exhibit I ----------
  const limitingConditions = [
    "Financial statements, general ledger detail, bank statements, tax returns and other information provided by the Company's management were accepted as accurate and complete without independent verification, except to the extent tested in the Cash Proof (Section 9).",
    "This report is not an audit, review or compilation, and we express no opinion or other form of assurance on the Company's financial statements.",
    'The report is valid only for the purpose and intended users stated in the Introduction and may not be used for any other purpose or by any other party without our written consent.',
    `Amounts are presented as of the dates and for the periods stated. We have no obligation to update the report for events or information that come to our attention after ${monthDayYear(input.reportDate)}.`,
    'Normalization adjustments reflect our understanding of the Company\'s operations and the supporting evidence available at the report date. Adjustments shown as pending are conditional on receipt of their supporting documentation.',
    'We assumed that the Company complies with applicable federal, state and local laws and regulations, including tax and environmental requirements, unless stated otherwise in this report.',
    'We assumed that the Company has no undisclosed liabilities, litigation or contingencies other than those listed in the Company Disclosures in Section 2.',
    'Industry, market and competitor information in Section 1 was obtained from public sources believed to be reliable but was not independently verified.',
    "This report is not a valuation of the Company or its assets and does not express an opinion on the purchase price, the loan amount or the borrower's ability to repay.",
    'Possession of this report does not carry with it the right of publication. No part of this report may be disseminated through advertising, public relations or other media without our prior written consent.',
  ];
  const limitingNarrative: SbaNarrative[] = [
    {
      heading: 'Assumptions and limiting conditions',
      segments: limitingConditions.map((text, i): BusinessOverviewNarrativeSegment => ({ type: 'numbered', marker: String(i + 1), text })),
    },
  ];

  // ---------- 8. Cash Proof ----------
  const revCell = (p: SbaPeriod, fn: (r: RevenueRoll) => string) => {
    const r = revenue[p.key];
    return isUnavailable(r) ? OPEN : fn(r);
  };
  const expCell = (p: SbaPeriod, fn: (e: ExpenseRoll) => string) => {
    const e = expense[p.key];
    return isUnavailable(e) ? OPEN : fn(e);
  };
  const orOpen = (value: number | null) => (value === null ? OPEN : money(value));
  const less = (value: number) => (Math.abs(value) < 0.005 ? NONE : money(-value));
  const add = (value: number) => (Math.abs(value) < 0.005 ? NONE : money(value));
  const revenueIssues = () => periods.map((p) => revenueIssue(p, revenue[p.key]));
  const expenseIssues = () => periods.map((p) => expenseIssue(p, expense[p.key]));
  const taxDifference = (p: SbaPeriod) => {
    const t = taxEntry(p);
    const r = revenue[p.key];
    if (p.kind !== 'FY') return 'N/A';
    if (!t || t.taxRevenue === null || isUnavailable(r) || r.missingDeposits > 0) return OPEN;
    const base = t.entry?.basis === 'CASH' ? r.customerReceipts : r.impliedRevenue;
    return base === null ? OPEN : `${money(round2(base - t.taxRevenue))} / ${pct(ratio(base - t.taxRevenue, t.taxRevenue))}`;
  };
  const receiptsBridge: SbaTable = {
    id: 'table-4',
    title: 'Table 12. Cash Proof receipts-to-revenue bridge',
    newPage: true,
    columns: ['Line item', ...periodHeaders, 'Source / disposition'],
    numeric: numericPeriodColumns,
    rows: [
      {
        cells: [
          'Gross deposits in statement entries',
          ...each((p) => revCell(p, (r) => money(r.bankDeposits))),
          periods
            .map((p) => {
              const r = revenue[p.key];
              return isUnavailable(r) ? `${p.label}: ${r.unavailable}` : `${p.label}: ${r.entries} of ${r.expectedEntries} account-months entered.`;
            })
            .join(' '),
        ],
      },
      { cells: ['Less transfers between company accounts', ...each((p) => revCell(p, (r) => less(r.transfers))), 'Transfers matched to another company account.'] },
      {
        cells: [
          'Less other non-sales deposits',
          ...each((p) => revCell(p, (r) => less(r.otherNonRevenue))),
          'Loan proceeds, owner contributions, refunds, asset sales and other non-revenue deposits.',
        ],
      },
      {
        cells: [
          'Add fees netted and receipts outside the tested accounts',
          ...each((p) => revCell(p, (r) => add(r.addBacks))),
          'Processor fees and chargebacks netted from deposits, and customer receipts held elsewhere.',
        ],
      },
      { cells: ['Less sales tax collected', ...each((p) => revCell(p, (r) => less(r.salesTax))), 'Sales tax included in customer deposits.'] },
      { tone: 'subtotal', cells: ['Customer receipts', ...each((p) => revCell(p, (r) => money(r.customerReceipts))), joinIssues('Deposits after the classifications above.', revenueIssues())] },
      {
        cells: [
          'Adjust receivables and other book basis items',
          ...each((p) => revCell(p, (r) => orOpen(r.basisChange))),
          'Change in receivables and contract assets, less change in deferred revenue.',
        ],
      },
      { tone: 'subtotal', cells: ['Implied revenue', ...each((p) => revCell(p, (r) => orOpen(r.impliedRevenue))), 'Customer receipts on the book basis.'] },
      { cells: ['Reported book revenue', ...each((p) => ifBooks(p, () => money(books[p.key].revenue))), joinIssues('Monthly income statement.', bookIssues())] },
      {
        tone: 'total',
        cells: [
          'Remaining difference vs. book',
          ...each((p) => revCell(p, (r) => differenceText(r.difference, r.variancePct))),
          periods.map((p) => `${p.label}: ${revCell(p, (r) => REVENUE_STATUS_LABELS[r.status])}.`).join(' '),
        ],
      },
      {
        cells: [
          'Tax return revenue',
          ...each((p) => {
            if (p.kind !== 'FY') return 'N/A';
            const t = taxEntry(p);
            return t?.taxRevenue != null ? money(t.taxRevenue) : 'Not provided';
          }),
          fiscal
            .map((p) => {
              const t = taxEntry(p);
              if (!t?.entry) return `${p.label}: no return entered.`;
              const form = t.entry.form ? TAX_RETURN_FORMS[t.entry.form].label : 'Return';
              return `${p.label}: ${form}, ${TAX_RETURN_BASIS_LABELS[t.entry.basis].toLowerCase()} basis.`;
            })
            .join(' '),
        ],
      },
      {
        cells: [
          'Remaining difference vs. tax revenue',
          ...each(taxDifference),
          'Cash-basis returns compare to customer receipts; accrual-basis returns compare to implied revenue.',
        ],
      },
    ],
  };

  const topNonOperating = (() => {
    const e = expense[ttm.key];
    if (isUnavailable(e)) return '';
    const items = (Object.entries(e.byCategory) as Array<[ExpenseAdjustmentCategory, number]>)
      .filter(([key, value]) => EXPENSE_ADJUSTMENT_CATEGORIES[key].sign < 0 && value >= 0.5)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([key, value]) => `${EXPENSE_ADJUSTMENT_CATEGORIES[key].label.toLowerCase()} ${money(value)}`);
    return items.length ? ` ${ttm.label} largest: ${items.join('; ')}.` : '';
  })();
  const disbursementsBridge: SbaTable = {
    id: 'table-5',
    title: 'Table 13. Cash Proof disbursements-to-expenses bridge',
    newPage: true,
    columns: ['Line item', ...periodHeaders, 'Source / disposition'],
    numeric: numericPeriodColumns,
    rows: [
      {
        cells: [
          'Gross disbursements from the tested accounts',
          ...each((p) => expCell(p, (e) => orOpen(e.disbursements))),
          joinIssues('Opening book cash plus statement deposits, less closing book cash.', expenseIssues()),
        ],
      },
      {
        cells: [
          'Less transfers and other non-P&L activity',
          ...each((p) => expCell(p, (e) => less(e.nonOperating))),
          `Transfers, debt service, owner draws, asset purchases and taxes.${topNonOperating}`,
        ],
      },
      {
        cells: [
          'Add operating and inventory payouts outside the bank',
          ...each((p) => expCell(p, (e) => add(e.addBacks))),
          'Business costs paid from cash on hand, personal cards or untested accounts.',
        ],
      },
      { tone: 'subtotal', cells: ['Reconstructed cash disbursements', ...each((p) => expCell(p, (e) => orOpen(e.operatingDisbursements))), 'Operating cash paid out.'] },
      {
        cells: [
          'Adjust payables and inventory',
          ...each((p) => expCell(p, (e) => orOpen(e.workingCapitalChange))),
          'Change in payables, less change in inventory.',
        ],
      },
      { tone: 'subtotal', cells: ['Implied P&L COGS and operating expenses', ...each((p) => expCell(p, (e) => orOpen(e.impliedCosts))), 'Operating cash paid out on the book basis.'] },
      { cells: ['Reported book COGS', ...each((p) => ifBooks(p, () => money(books[p.key].cogs))), joinIssues('Monthly income statement.', bookIssues())] },
      {
        cells: [
          'Reported book operating expenses',
          ...each((p) => ifBooks(p, () => money(books[p.key].operatingExpense))),
          'Excludes interest, depreciation and amortization.',
        ],
      },
      {
        tone: 'total',
        cells: [
          'Remaining difference vs. books',
          ...each((p) => expCell(p, (e) => differenceText(e.difference, e.variancePct))),
          periods.map((p) => `${p.label}: ${expCell(p, (e) => REVENUE_STATUS_LABELS[e.status])}.`).join(' '),
        ],
      },
    ],
  };

  const tolerance = cp.engagement?.balanceTolerance ?? 1;
  const coverageRows: SbaTableRow[] = periods.map((p) => {
    const r = revenue[p.key];
    const sampled = samplesIn(p);
    const tied = sampled.filter((s) => s.status === 'TIED' || s.status === 'CLEARED').length;
    if (isUnavailable(r)) return { cells: [p.label, 'Tested accounts', r.unavailable, NONE, 'Extend the Cash Proof review period.'] };
    const missingMonths = p.months.filter((m) => included.some((a) => !a.deposits[m]));
    return {
      cells: [
        p.label,
        included.length ? included.map((a) => accountLabel(a.id)).join(', ') : 'No tested accounts',
        `${r.entries} of ${r.expectedEntries} account-month deposit entries; ${tied} of ${sampled.length} sampled tie-outs tied or cleared.`,
        NONE,
        missingMonths.length ? `Enter statement deposits for ${monthListLabel(missingMonths)}.` : 'Complete.',
      ],
    };
  });
  const periodMonths = new Set(periods.flatMap((p) => p.months));
  const tieOutExceptions = cp.samples.filter((s) => s.status === 'EXCEPTION' && periodMonths.has(s.month));
  for (const s of tieOutExceptions) {
    coverageRows.push({
      cells: [
        monthLabel(s.month),
        accountLabel(s.bankAccountId),
        s.tieOut.difference !== null && Math.abs(s.tieOut.difference) > tolerance
          ? 'Book cash does not tie to the statement'
          : s.tieOut.statementFoots === false
            ? 'Statement does not foot'
            : 'Beginning balance differs from prior ending',
        money(s.tieOut.difference ?? s.tieOut.footDifference ?? s.tieOut.continuityDifference ?? 0),
        s.exceptionNote || 'Trace the reconciling item.',
      ],
    });
  }
  for (const p of periods) {
    const endMonth = p.months[p.months.length - 1];
    const c = cp.completeness[endMonth];
    if (!c || c.difference === null || Math.abs(c.difference) <= tolerance) continue;
    coverageRows.push({
      cells: [
        monthLabel(endMonth),
        'Book cash / balance sheet',
        `Tested accounts total ${money(c.bookTotal ?? 0)} vs. balance-sheet cash ${money(c.balanceSheetCash ?? 0)}`,
        money(Math.abs(c.difference)),
        'Tie safe, register and other cash accounts to the balance sheet.',
      ],
    });
  }
  const openByType = new Map<string, { count: number; amount: number }>();
  for (const e of cp.transactionExceptions.filter((x) => x.status === 'OPEN')) {
    const entry = openByType.get(e.type) || { count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += Math.abs(e.amount);
    openByType.set(e.type, entry);
  }
  for (const [type, entry] of openByType) {
    coverageRows.push({
      cells: [
        'Review period',
        'Transaction matching',
        `${entry.count} × ${TRANSACTION_EXCEPTION_TYPES[type as keyof typeof TRANSACTION_EXCEPTION_TYPES]?.label || type}`,
        money(entry.amount),
        'Open. See Exhibit G.',
      ],
    });
  }
  const coverage: SbaTable = {
    id: 'table-6',
    title: 'Table 14. Coverage and material exceptions',
    newPage: true,
    columns: ['Period / ID', 'Source', 'Coverage or exception', 'Amount', 'Status / next action'],
    numeric: [3],
    rows: coverageRows,
  };

  const untested = (rolls: Record<string, RevenueRoll | ExpenseRoll | Unavailable>) =>
    periods.filter((p) => {
      const roll = rolls[p.key];
      return isUnavailable(roll) || roll.missingDeposits > 0;
    });
  const coverageFinding = (rolls: Record<string, RevenueRoll | ExpenseRoll | Unavailable>) => {
    const gaps = untested(rolls);
    const tested = periods.filter((p) => !gaps.includes(p));
    if (!gaps.length) return `Statement activity is entered for every account-month in all ${numberWord(periods.length)} periods.`;
    const detail = gaps
      .map((p) => {
        const r = revenue[p.key];
        return isUnavailable(r) ? `${p.label} is outside the Cash Proof review period` : `${p.label} has ${r.entries} of ${r.expectedEntries} account-months entered`;
      })
      .join('; ');
    return tested.length
      ? `${joinAnd(tested.map((p) => p.label))} ${tested.length === 1 ? 'is' : 'are'} fully tested. ${capitalize(detail)}, so ${gaps.length === 1 ? 'that period is' : 'those periods are'} not reconciled.`
      : `No period is fully tested: ${detail}.`;
  };
  const gapFinding = (p: SbaPeriod, roll: RevenueRoll | ExpenseRoll, kind: 'revenue' | 'costs') => {
    const tolerancePct = (kind === 'revenue' ? cp.revenueReconciliation?.tolerancePct : cp.expenseReconciliation?.tolerancePct) ?? 0;
    const implied = 'impliedRevenue' in roll ? roll.impliedRevenue : roll.impliedCosts;
    const reported = 'reportedRevenue' in roll ? roll.reportedRevenue : roll.reportedCosts;
    if (roll.difference === null || implied === null || reported === null) return null;
    const book = kind === 'revenue' ? 'book revenue' : 'book COGS and operating expenses';
    if (roll.status === 'RECONCILED') {
      return `In ${p.label}, ${kind === 'revenue' ? 'customer deposits' : 'cash paid out'} of ${money(implied)} support${kind === 'revenue' ? '' : 's'} ${book} of ${money(reported)} within the ${pct(tolerancePct)} tolerance.`;
    }
    const over = roll.difference > 0;
    const size = `${money(Math.abs(roll.difference))} (${pct(Math.abs(roll.variancePct ?? 0))})`;
    const explained = roll.status === 'EXPLAINED' ? ' The difference has an explanation recorded in the Cash Proof.' : '';
    if (kind === 'revenue') {
      return over
        ? `In ${p.label}, ${book} of ${money(reported)} exceeds the ${money(implied)} supported by customer deposits by ${size}. Unsupported revenue can reflect cash sales not deposited, receipts held in accounts outside the test, or deposits classified as transfers, and should be resolved before the revenue is relied on.${explained}`
        : `In ${p.label}, customer deposits of ${money(implied)} exceed ${book} of ${money(reported)} by ${size}, which can indicate unrecorded sales or non-sales deposits not yet classified.${explained}`;
    }
    return over
      ? `In ${p.label}, ${book} of ${money(reported)} exceed the ${money(implied)} paid from the tested accounts by ${size}. These costs may have been paid from cash on hand, personal cards or untested accounts, or may be non-cash entries, and should be traced to their source.${explained}`
      : `In ${p.label}, cash paid from the tested accounts of ${money(implied)} exceeds ${book} of ${money(reported)} by ${size}, which can indicate unrecorded expenses or non-P&L payments not yet classified.${explained}`;
  };

  const receiptsFindings: string[] = [coverageFinding(revenue)];
  const expenseFindings: string[] = [coverageFinding(expense)];
  for (const p of periods) {
    const r = revenue[p.key];
    if (!isUnavailable(r) && r.missingDeposits === 0) {
      const gap = gapFinding(p, r, 'revenue');
      if (gap) receiptsFindings.push(gap);
      if (r.bankDeposits > 0 && r.transfers / r.bankDeposits >= 0.3) {
        receiptsFindings.push(
          `Transfers between company accounts remove ${money(r.transfers)} (${pct(ratio(r.transfers, r.bankDeposits))} of gross deposits) in ${p.label}. Each transfer should match a withdrawal from another company account so customer receipts are not understated.`,
        );
      }
    }
    const e = expense[p.key];
    if (!isUnavailable(e) && e.missingDeposits === 0) {
      const gap = gapFinding(p, e, 'costs');
      if (gap) expenseFindings.push(gap);
      const top = (Object.entries(e.byCategory) as Array<[ExpenseAdjustmentCategory, number]>)
        .filter(([key, value]) => EXPENSE_ADJUSTMENT_CATEGORIES[key].sign < 0 && value >= 0.5)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      if (top.length && e.nonOperating >= 0.5) {
        expenseFindings.push(
          `Of the ${money(e.nonOperating)} removed as non-P&L activity in ${p.label}, the largest items are ${joinAnd(
            top.map(([key, value]) => `${EXPENSE_ADJUSTMENT_CATEGORIES[key].label.toLowerCase()} of ${money(value)}`),
          )}.`,
        );
      }
    }
  }
  for (const p of fiscal) {
    const t = taxEntry(p);
    if (!t || t.taxRevenue === null || !books[p.key].complete) continue;
    const diff = books[p.key].revenue - t.taxRevenue;
    receiptsFindings.push(
      Math.abs(diff) <= Math.max(1, Math.abs(t.taxRevenue) * 0.01)
        ? `${p.label} tax return revenue of ${money(t.taxRevenue)} agrees with book revenue of ${money(books[p.key].revenue)} within ${money(Math.abs(diff))}.`
        : `${p.label} book revenue of ${money(books[p.key].revenue)} is ${money(Math.abs(diff))} ${diff > 0 ? 'above' : 'below'} the ${money(t.taxRevenue)} reported on the tax return, which should be explained.`,
    );
  }

  const coverageFindings: string[] = [];
  {
    const sampleText = periods
      .map((p) => {
        const sampled = samplesIn(p);
        if (!sampled.length) return null;
        const tied = sampled.filter((s) => s.status === 'TIED' || s.status === 'CLEARED').length;
        return `${tied} of ${sampled.length} in ${p.label}`;
      })
      .filter((part): part is string => !!part);
    if (sampleText.length) coverageFindings.push(`Sampled month-end tie-outs tied or cleared: ${joinAnd(sampleText)}. Samples not yet tied should be completed before the Cash Proof is locked.`);
    if (tieOutExceptions.length) {
      const total = sum(tieOutExceptions.map((s) => Math.abs(s.tieOut.difference ?? s.tieOut.footDifference ?? s.tieOut.continuityDifference ?? 0)));
      coverageFindings.push(
        `${capitalize(plural(tieOutExceptions.length, 'statement tie-out'))} ${tieOutExceptions.length === 1 ? 'is an exception' : 'are exceptions'}, totaling ${money(total)}, in ${joinAnd(
          [...new Set(tieOutExceptions.map((s) => monthLabel(s.month)))],
        )}.`,
      );
    }
    const cashGaps = periods
      .map((p) => ({ month: p.months[p.months.length - 1], c: cp.completeness[p.months[p.months.length - 1]] }))
      .filter(({ c }) => c && c.difference !== null && Math.abs(c.difference) > tolerance);
    const describeGaps = (gaps: typeof cashGaps) => joinAnd(gaps.map(({ month, c }) => `${monthLabel(month)} by ${money(Math.abs(c!.difference!))}`));
    const sheetHigher = cashGaps.filter(({ c }) => (c!.balanceSheetCash ?? 0) > (c!.bookTotal ?? 0));
    const testedHigher = cashGaps.filter(({ c }) => (c!.balanceSheetCash ?? 0) <= (c!.bookTotal ?? 0));
    if (sheetHigher.length) {
      coverageFindings.push(
        `Balance-sheet cash exceeds the tested bank accounts at ${describeGaps(sheetHigher)}. Cash on hand, register funds or other accounts should be tied to the balance sheet so all cash is tested.`,
      );
    }
    if (testedHigher.length) {
      coverageFindings.push(`The tested bank accounts exceed balance-sheet cash at ${describeGaps(testedHigher)}, so cash on the balance sheet may be understated.`);
    }
    const openCount = sum([...openByType.values()].map((v) => v.count));
    const openAmount = sum([...openByType.values()].map((v) => v.amount));
    if (openCount) {
      const largest = [...openByType.entries()].sort((a, b) => b[1].amount - a[1].amount)[0];
      coverageFindings.push(
        `${capitalize(plural(openCount, 'transaction-matching exception'))} totaling ${money(openAmount)} remain open; the largest group is ${largest[1].count} × ${(
          TRANSACTION_EXCEPTION_TYPES[largest[0] as keyof typeof TRANSACTION_EXCEPTION_TYPES]?.label || largest[0]
        ).toLowerCase()} (${money(largest[1].amount)}). Exhibit G lists each item.`,
      );
    }
    if (!coverageFindings.length) coverageFindings.push('No coverage gaps or open exceptions remain for the periods presented.');
  }

  // ---------- 9. Post-close earnings sustainability ----------
  const ttmBooks = books[ttm.key];
  const quarterOf = (months: string[]) => {
    let best: { months: string[]; revenue: number; cogs: number } | null = null;
    for (let i = 0; i + 3 <= months.length; i += 3) {
      const q = months.slice(i, i + 3);
      const rev = sum(q.map((m) => bookMonths[m]?.revenue || 0));
      const cogs = sum(q.map((m) => bookMonths[m]?.cogs || 0));
      if (!best || rev > best.revenue) best = { months: q, revenue: rev, cogs };
    }
    return best;
  };
  const peak = quarterOf(ttm.months);
  const margins = periods.map((p) => (books[p.key].complete ? ratio(books[p.key].grossProfit, books[p.key].revenue) : null));
  const known = margins.filter((m): m is number => m !== null);
  const marginSpread = known.length >= 2 ? Math.max(...known) - Math.min(...known) : null;
  const latest = bookMonths[ttmEnd];
  const yearAgo = bookMonths[shiftYearMonth(ttmEnd, -12)];
  const ownerComp = register.filter((r) => r.bucket === 'OWNER_COMP');
  const replacement = register.find((r) => r.key === 'marketReplacementSalary');
  const nonRecurring = register.filter((r) => r.bucket === 'NON_RECURRING');
  const nonRecurringTtm = sum(nonRecurring.map((r) => r.amounts[ttm.key]));
  const sustainability: SbaTable = {
    id: 'table-7',
    title: 'Table 15. Post-close earnings risks',
    columns: ['Driver', 'Available evidence', 'Post-close support needed', 'Effect / status'],
    numeric: [],
    rows: [
      [
        'Sales and tender mix',
        `${ttm.label} book revenue ${ttmBooks.complete ? money(ttmBooks.revenue) : 'open'}. Merchant processor reports: ${docStatus(/merchant processor/i).toLowerCase()}.`,
        'POS sales, tender mix, refunds, gift cards and processor settlement reports.',
        `Sales-to-cash proof: ${revCell(ttm, (r) => REVENUE_STATUS_LABELS[r.status]).toLowerCase()}.`,
      ],
      [
        'Concentration and continuity',
        `Receivables aging and customer data: ${docStatus(/receivables aging/i).toLowerCase()}. Customer contracts: ${docStatus(/customer contracts/i).toLowerCase()}.`,
        'Sales by customer or channel and repeat-customer patterns.',
        RECEIVED.has(docRequirement(/receivables aging/i)?.status || '') ? 'Customer data received.' : 'Concentration unquantified.',
      ],
      [
        'Seasonality and margin',
        `Gross margin ${periods.map((p, i) => `${p.label} ${margins[i] === null ? 'open' : pct(margins[i])}`).join(', ')}.${
          peak ? ` Highest ${ttm.label} quarter ${monthLabel(peak.months[0])} – ${monthLabel(peak.months[2])}: ${money(peak.revenue)} at ${pct(ratio(peak.revenue - peak.cogs, peak.revenue))} gross margin.` : ''
        }`,
        'Cost mapping, shrink, markdowns and inventory accounting.',
        marginSpread === null ? 'Durability open.' : marginSpread > 5 ? `Margin moved ${marginSpread.toFixed(1)} points between periods; confirm durability.` : 'Margin consistent across periods.',
      ],
      [
        'Occupancy',
        `${ttm.label} rent ${ttmBooks.complete ? money(ttmBooks.rent) : 'open'}. Lease agreements: ${docStatus(/lease agreements/i).toLowerCase()}.`,
        'Assignment, escalators, options and other occupancy charges.',
        RECEIVED.has(docRequirement(/lease agreements/i)?.status || '') ? 'Lease received; verify terms.' : 'Lease terms unverified.',
      ],
      [
        'Owner and staffing',
        `${ttm.label} payroll ${ttmBooks.complete ? money(ttmBooks.payroll) : 'open'}. Owner compensation adjustments ${signedMoney(sum(ownerComp.map((r) => r.amounts[ttm.key])))}. Owner payroll detail: ${docStatus(/owner and family payroll/i).toLowerCase()}.`,
        'Owner duties, coverage plan, replacement cost and payroll burden.',
        replacement && Math.abs(replacement.amounts[ttm.key]) >= 0.5
          ? `Replacement cost of ${money(Math.abs(replacement.amounts[ttm.key]))} included.`
          : 'No market replacement salary entered.',
      ],
      [
        'Inventory and working capital',
        latest
          ? `${monthLabel(ttmEnd)} inventory ${money(latest.inventory)}, receivables ${money(latest.receivables)}, payables ${money(latest.payables)}.`
          : `No balance sheet for ${monthLabel(ttmEnd)}.`,
        'Count, aging, markdown risk and inventory transferred at closing.',
        latest && yearAgo
          ? `Inventory ${latest.inventory >= yearAgo.inventory ? 'up' : 'down'} ${money(Math.abs(latest.inventory - yearAgo.inventory))} over the ${ttm.label}.`
          : 'Year-over-year change open.',
      ],
      [
        'Repairs and sustaining costs',
        `${ttm.label} non-recurring adjustments ${signedMoney(nonRecurringTtm)}; depreciation and amortization ${ttmBooks.complete ? money(ttmBooks.depreciationAmortization) : 'open'}. Fixed-asset and maintenance records: ${docStatus(/fixed-asset/i).toLowerCase()}.`,
        'Invoices, payment, service timing and maintenance history.',
        nonRecurring.some((r) => registerIsPending(r, reportable)) ? 'Support needed for non-recurring items.' : Math.abs(nonRecurringTtm) >= 0.5 ? 'Non-recurring items supported.' : 'No non-recurring items.',
      ],
    ].map((cells) => ({ cells })),
  };

  // ---------- Exhibits A and B ----------
  const activeMonths = Object.keys(bookMonths).filter((m) => isActiveMonth(bookMonths[m])).sort();
  const requirements = tracker?.documentRequirements.filter((d) => d.required) ?? [];
  const outstanding = requirements.filter((d) => !RECEIVED.has(d.status) && d.status !== 'NOT_NEEDED');
  const sourceRegister: SbaTable = {
    id: 'exhibit-a',
    title: 'A. Scope and source register',
    columns: ['Source', 'Available information and open items'],
    numeric: [],
    rows: [
      [
        'Transaction records',
        `${tracker?.engagementType || 'Engagement type not entered'}. Business purchase price: ${tracker?.businessPurchasePrice || 'not entered'}. Proposed borrower: ${tracker?.proposedBorrower || 'not entered'}.`,
      ],
      [
        'Internal books',
        activeMonths.length
          ? `${accountingSystemLabel(input.company.accountingSystem)} books with activity ${monthLabel(activeMonths[0])} – ${monthLabel(activeMonths[activeMonths.length - 1])} in the report window.`
          : 'No book activity in the report window.',
      ],
      [
        'Tax records',
        fiscal
          .map((p) => {
            const t = taxEntry(p);
            if (!t?.entry || t.taxRevenue === null) return `${p.label}: not provided.`;
            const form = t.entry.form ? TAX_RETURN_FORMS[t.entry.form].label : 'Return';
            return `${p.label}: ${form}, ${TAX_RETURN_BASIS_LABELS[t.entry.basis].toLowerCase()} basis, revenue ${money(t.taxRevenue)} (${t.entry.source === 'read' ? 'read from the Data Room' : 'entered'}).`;
          })
          .join(' ') + ` IRS transcripts: ${irsStatus.toLowerCase()}.`,
      ],
      [
        'Bank and operating records',
        `${included.length} tested account${included.length === 1 ? '' : 's'}${included.length ? `: ${included.map((a) => accountLabel(a.id)).join(', ')}` : ''}. ${cp.bankStatementDocuments.length} statements in the Data Room.${
          cp.engagement ? ` Cash Proof status: ${capitalize(cp.engagement.status.toLowerCase())}.` : ''
        }`,
      ],
      [
        'Document requests',
        requirements.length
          ? `${requirements.length - outstanding.length} of ${requirements.length} required records received.${outstanding.length ? ` Outstanding: ${outstanding.map((d) => d.requirement).join('; ')}.` : ''}`
          : 'No document requests tracked.',
      ],
    ].map((cells) => ({ cells })),
  };

  const historyColumns = input.ytd ? [fyPrior, fyLatest, input.ytd, ttm] : [fyPrior, fyLatest, ttm];
  const historyBooks = historyColumns.map((p) => bookTotals(p, bookMonths));
  const historyRow = (label: string, fn: (b: BookTotals) => number, basis: string, tone?: SbaTableRow['tone']): SbaTableRow => ({
    tone,
    cells: [label, ...historyBooks.map((b) => (b.covered.length ? money(fn(b)) : OPEN)), basis],
  });
  const historicalControls: SbaTable = {
    id: 'exhibit-b',
    title: 'B. Historical financial controls',
    columns: ['Book measure', ...historyColumns.map((p) => p.label), 'Basis'],
    numeric: historyColumns.map((_, i) => i + 1),
    rows: [
      historyRow('Revenue', (b) => b.revenue, 'Sum of monthly income statements.'),
      historyRow('COGS', (b) => b.cogs, 'Sum of monthly income statements.'),
      historyRow('Gross profit', (b) => b.grossProfit, 'Revenue less COGS.', 'subtotal'),
      historyRow('Payroll', (b) => b.payroll, 'Sum of monthly income statements.'),
      historyRow('Rent', (b) => b.rent, 'Sum of monthly income statements.'),
      historyRow('Total expenses incl. interest', (b) => b.expense, 'Operating expenses including interest and D&A.'),
      historyRow('Interest', (b) => b.interest, 'Sum of monthly income statements.'),
      historyRow('Pretax income', (b) => b.pretax, 'Gross profit less total expenses.', 'subtotal'),
      historyRow('EBITDA', (b) => b.ebitda, 'Pretax income plus interest and D&A.', 'total'),
      { cells: ['Months with activity', ...historyBooks.map((b, i) => `${b.covered.length} of ${historyColumns[i].months.length}`), 'Months with revenue, COGS or expenses.'] },
    ],
  };

  // ---------- Exhibits C and D ----------
  const adjustmentRegister: SbaTable = {
    id: 'exhibit-c',
    title: 'C. Proposed adjustment register',
    columns: ['ID / item', 'EBITDA effect by period', 'Evidence and disposition'],
    numeric: [],
    rows: register.map((r) => {
      const effects = reportable.filter((p) => Math.abs(r.amounts[p.key]) >= 0.5).map((p) => `${p.label} ${signedMoney(r.amounts[p.key])}`);
      const status = effects.length === 0 ? '' : registerIsPending(r, reportable) ? ' Support needed.' : ' Supported.';
      return { cells: [`${r.id} ${r.label}`, effects.length ? effects.join('; ') : 'None', `${registerEvidence(r, periods)}${status}`] };
    }),
  };

  const withdrawalsFor = (accountId: string, month: string): number | null => {
    const sample = cp.samples.find((s) => s.bankAccountId === accountId && s.month === month);
    if (sample?.statementWithdrawals != null) return sample.statementWithdrawals;
    const read = cp.statementScan?.results.find(
      (r) => r.bankAccountId === accountId && r.month === month && (r.status === 'APPLIED' || r.status === 'VERIFIED') && r.parsed?.withdrawals != null,
    );
    return read?.parsed?.withdrawals ?? null;
  };
  const statementTotalsRows: SbaTableRow[] = [];
  for (const p of periods) {
    for (const a of included) {
      const entered = p.months.filter((m) => a.deposits[m]);
      const withdrawals = p.months.map((m) => withdrawalsFor(a.id, m)).filter((v): v is number => v !== null);
      statementTotalsRows.push({
        cells: [
          p.label,
          accountLabel(a.id),
          `${entered.length} of ${p.months.length}`,
          entered.length ? money(sum(entered.map((m) => a.deposits[m].value))) : NONE,
          withdrawals.length
            ? `${money(sum(withdrawals))}${withdrawals.length < entered.length ? ` (${withdrawals.length} mo.)` : ''}`
            : NONE,
        ],
      });
    }
  }
  const statementTotals: SbaTable = {
    id: 'exhibit-d',
    title: 'D. Statement totals by period',
    columns: ['Window', 'Bank', 'Month entries', 'Deposits', 'Withdrawals'],
    numeric: [3, 4],
    rows: statementTotalsRows,
  };
  const activityColumns = included.flatMap((a) => [`${accountLabel(a.id)} deposits`, `${accountLabel(a.id)} withdrawals`]);
  const activityTotals = included.flatMap((a) => [
    sum(ttm.months.map((m) => a.deposits[m]?.value ?? 0)),
    sum(ttm.months.map((m) => withdrawalsFor(a.id, m) ?? 0)),
  ]);
  const statementActivity: SbaTable = {
    id: 'exhibit-d-activity',
    title: `${ttm.label} statement activity`,
    columns: ['Statement month', ...activityColumns],
    numeric: activityColumns.map((_, i) => i + 1),
    rows: [
      ...ttm.months.map((m) => ({
        cells: [
          monthLabel(m),
          ...included.flatMap((a) => {
            const w = withdrawalsFor(a.id, m);
            return [a.deposits[m] ? money(a.deposits[m].value) : OPEN, w === null ? OPEN : money(w)];
          }),
        ],
      })),
      { tone: 'total' as const, cells: ['Total', ...activityTotals.map(money)] },
    ],
  };
  const tieOuts: SbaTable = {
    id: 'exhibit-d-tieouts',
    title: 'Selected cash balance tie-outs',
    columns: ['Month / account', 'Statement ending', 'Reconciling items', 'Book cash', 'Remaining', 'Status'],
    numeric: [1, 2, 3, 4],
    rows: cp.samples
      .filter((s) => included.some((a) => a.id === s.bankAccountId) && s.statementEnding !== null)
      .map((s) => ({
        cells: [
          `${monthLabel(s.month)} ${accountLabel(s.bankAccountId)}`,
          s.statementEnding === null ? OPEN : money(s.statementEnding),
          money(s.reconcilingItems ?? 0),
          s.tieOut.bookBalance === null ? OPEN : money(s.tieOut.bookBalance),
          s.tieOut.difference === null ? OPEN : money(s.tieOut.difference),
          capitalize(s.status.toLowerCase()),
        ],
      })),
  };
  const awaiting = cp.samples.filter((s) => included.some((a) => a.id === s.bankAccountId) && s.statementEnding === null);
  if (awaiting.length) {
    tieOuts.rows.push({
      cells: [`${awaiting.length} sampled account-month${awaiting.length === 1 ? '' : 's'} awaiting statements`, NONE, NONE, NONE, NONE, 'Requested'],
    });
  }

  // ---------- Exhibits E and F ----------
  const revenuePeriods = cp.revenueReconciliation?.periods ?? [];
  type RevenuePeriod = (typeof revenuePeriods)[number];
  const transfersOf = (p: RevenuePeriod) => Number(p.byCategory.TRANSFER_IN) || 0;
  const receiptsControls: SbaTable = {
    id: 'exhibit-e',
    title: 'E. Receipts controls by fiscal period',
    columns: ['Control', ...revenuePeriods.map((p) => p.label)],
    numeric: revenuePeriods.map((_, i) => i + 1),
    rows: (
      [
        ['Bank deposits', (p: RevenuePeriod) => money(p.bankDeposits)],
        ['Transfers deducted', (p: RevenuePeriod) => less(transfersOf(p))],
        ['Other non-revenue deposits deducted', (p: RevenuePeriod) => less(p.nonRevenueDeposits - transfersOf(p))],
        ['Add-backs', (p: RevenuePeriod) => add(p.addBacks)],
        ['Customer receipts', (p: RevenuePeriod) => money(p.adjustedDeposits)],
        ['Implied revenue', (p: RevenuePeriod) => orOpen(p.impliedRevenue)],
        ['Book revenue', (p: RevenuePeriod) => orOpen(p.reportedRevenue)],
        ['Remaining difference', (p: RevenuePeriod) => orOpen(p.difference)],
        ['Variance as % of books', (p: RevenuePeriod) => pct(p.variancePct)],
        ['Statement months missing', (p: RevenuePeriod) => String(p.missingDeposits)],
        ['Status', (p: RevenuePeriod) => REVENUE_STATUS_LABELS[p.status]],
      ] as Array<[string, (p: RevenuePeriod) => string]>
    ).map(([label, fn]) => ({ cells: [label, ...revenuePeriods.map(fn)] })),
  };
  const expensePeriods = cp.expenseReconciliation?.periods ?? [];
  type ExpensePeriod = (typeof expensePeriods)[number];
  const expenseControls: SbaTable = {
    id: 'exhibit-f',
    title: 'F. Expense bridge by fiscal period',
    columns: ['Control', ...expensePeriods.map((p) => p.label)],
    numeric: expensePeriods.map((_, i) => i + 1),
    rows: (
      [
        ['Gross disbursements', (p: ExpensePeriod) => orOpen(p.disbursements)],
        ['Non-operating payments deducted', (p: ExpensePeriod) => less(p.nonOperating)],
        ['Costs paid outside the tested accounts', (p: ExpensePeriod) => add(p.addBacks)],
        ['Reconstructed cash disbursements', (p: ExpensePeriod) => orOpen(p.operatingDisbursements)],
        [
          'Payables and inventory change',
          (p: ExpensePeriod) => (p.payablesChange === null || p.inventoryChange === null ? OPEN : money(p.payablesChange - p.inventoryChange)),
        ],
        ['Implied COGS and operating expenses', (p: ExpensePeriod) => orOpen(p.impliedCosts)],
        ['Book COGS and operating expenses', (p: ExpensePeriod) => orOpen(p.reportedCosts)],
        ['Remaining difference', (p: ExpensePeriod) => orOpen(p.difference)],
        ['Variance as % of books', (p: ExpensePeriod) => pct(p.variancePct)],
        ['Status', (p: ExpensePeriod) => REVENUE_STATUS_LABELS[p.status]],
      ] as Array<[string, (p: ExpensePeriod) => string]>
    ).map(([label, fn]) => ({ cells: [label, ...expensePeriods.map(fn)] })),
  };

  // ---------- Exhibit G ----------
  const exceptionLabel = (type: string) => TRANSACTION_EXCEPTION_TYPES[type as keyof typeof TRANSACTION_EXCEPTION_TYPES]?.label || type;
  const openExceptions = cp.transactionExceptions.filter((e) => e.status === 'OPEN');
  const grouped = new Set(['STALE_OUTSTANDING_CHECK', 'BANK_FEES_INTEREST']);
  const exceptionItems: Array<[string, string]> = [];
  for (const e of openExceptions.filter((x) => !grouped.has(x.type))) {
    exceptionItems.push([
      `${accountLabel(e.bankAccountId)} ${exceptionLabel(e.type).toLowerCase()}${e.date ? `, ${shortDate(e.date)}` : ''}. ${e.description}`.trim(),
      money(Math.abs(e.amount)),
    ]);
  }
  for (const type of grouped) {
    const items = openExceptions.filter((x) => x.type === type);
    if (!items.length) continue;
    const dates = items.map((x) => x.date).filter(Boolean).sort() as string[];
    exceptionItems.push([
      `${items.length} ${exceptionLabel(type).toLowerCase()}${items.length === 1 ? '' : ' items'}${dates.length ? `, ${shortDate(dates[0])} – ${shortDate(dates[dates.length - 1])}` : ''}.`,
      money(sum(items.map((x) => Math.abs(x.amount)))),
    ]);
  }
  for (const s of tieOutExceptions) {
    exceptionItems.push([`${accountLabel(s.bankAccountId)} ${monthLabel(s.month)} balance tie-out.`, money(Math.abs(s.tieOut.difference ?? 0))]);
  }
  const lastCompleteness = cp.completeness[ttmEnd];
  if (lastCompleteness?.difference != null && Math.abs(lastCompleteness.difference) > tolerance) {
    exceptionItems.push([`${monthLabel(ttmEnd)} balance-sheet cash differs from the tested accounts.`, money(Math.abs(lastCompleteness.difference))]);
  }
  const exceptionSummary: SbaTable = {
    id: 'exhibit-g',
    title: 'G. Exceptions and procedures',
    columns: ['ID', 'Open item', 'Amount / status'],
    numeric: [2],
    nowrap: [0],
    rows: exceptionItems.length
      ? exceptionItems.map(([item, amount], i) => ({ cells: [`G-${String(i + 1).padStart(2, '0')}`, item, amount] }))
      : [{ cells: [NONE, 'No open exceptions.', NONE] }],
  };
  const matching: SbaTable = {
    id: 'exhibit-g-matching',
    title: 'Book-to-bank transaction matching',
    columns: ['Account', 'Bank transactions matched', 'Dollars matched', 'Outstanding book entries'],
    numeric: [2, 3],
    rows: (cp.transactionMatch?.accounts ?? [])
      .filter((a) => included.some((x) => x.id === a.bankAccountId))
      .map((a) => ({
        cells: [
          accountLabel(a.bankAccountId),
          `${a.matchedBankLines} of ${a.bankLines}`,
          `${money(a.matchedBankDollars)} of ${money(a.bankDollars)} (${pct(ratio(a.matchedBankDollars, a.bankDollars))})`,
          String(a.outstandingBookLines),
        ],
      })),
  };
  if (matching.rows.length === 0) matching.rows.push({ cells: ['No matching run', NONE, NONE, NONE] });
  const exceptionLog: SbaTable = {
    id: 'exhibit-g-log',
    title: 'Transaction exception log',
    columns: ['Date', 'Account', 'Exception', 'Amount', 'Status'],
    numeric: [3],
    nowrap: [0],
    rows: cp.transactionExceptions
      .filter((e) => e.status !== 'AUTO_RESOLVED')
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .map((e) => ({
        cells: [
          e.date ? shortDate(e.date) : NONE,
          accountLabel(e.bankAccountId),
          `${exceptionLabel(e.type)}${e.description ? `: ${e.description}` : ''}`,
          money(e.amount),
          capitalize(e.status.toLowerCase().replaceAll('_', ' ')),
        ],
      })),
  };
  if (exceptionLog.rows.length === 0) exceptionLog.rows.push({ cells: [NONE, NONE, 'No open or cleared exceptions.', NONE, NONE] });
  const autoResolved = cp.transactionExceptions.filter((e) => e.status === 'AUTO_RESOLVED').length;
  if (autoResolved) {
    exceptionLog.rows.push({ cells: [NONE, NONE, `${autoResolved} exceptions resolved by later matching runs are not listed.`, NONE, NONE] });
  }

  // ---------- Exhibit H ----------
  const operatingEvidence: SbaTable = {
    id: 'exhibit-h',
    title: 'H. Operating evidence',
    columns: ['Record', 'Credit question', 'Status'],
    numeric: [],
    rows: requirements.length
      ? requirements.map((d) => ({ cells: [d.requirement, creditQuestion(d.requirement), DOCUMENT_STATUS_LABELS[d.status] || d.status] }))
      : [{ cells: ['No document requests tracked', NONE, NONE] }],
  };

  // ---------- Transmittal letter ----------
  const ttmEbitda = earnings[ttm.key]?.ebitda ?? books[ttm.key].ebitda;
  const outstandingDocuments = requirements.filter((d) => !DOCUMENT_DONE_STATUSES.has(d.status)).length;
  const openBankExceptions = cp.transactionExceptions.filter((e) => e.status === 'OPEN').length;
  const openItems = [
    books[ttm.key].complete ? null : `the books for the ${ttm.label} period are incomplete, so its earnings are shown as Open`,
    pendingLines.length ? `${plural(pendingLines.length, 'adjustment')} without a supporting note (Exhibit C)` : null,
    openBankExceptions ? `${plural(openBankExceptions, 'open bank-transaction exception')} (Exhibit G)` : null,
    outstandingDocuments ? `${plural(outstandingDocuments, 'required document')} not yet received (Exhibit H)` : null,
  ].filter((item): item is string => !!item);
  const letter: SbaTransmittalLetter = {
    date: monthDayYear(input.reportDate),
    addressee: tracker?.preparedFor || tracker?.lenderName || '[Lender]',
    addressLines: tracker?.lenderAddressLines ?? [],
    attention: tracker?.loanOfficerName || null,
    subject: input.company.name,
    sbaLoanNumber: tracker?.sbaLoanNumber || null,
    engagementLetterDate: dateOnly(tracker?.engagementLetterDate ?? null),
    reviewPeriod: `${longMonth(periods[0].months[0])} through ${longMonth(ttmEnd)}`,
    transaction: tracker?.transactionType || tracker?.engagementType || null,
    proposedBorrower: tracker?.proposedBorrower || null,
    businessPurchasePrice: tracker?.businessPurchasePrice || null,
    preparedUnder: tracker?.preparedUnder || null,
    policyReference: SBA_POLICY_REFERENCE,
    ttm: books[ttm.key].complete
      ? { label: ttm.label, ebitda: money(ttmEbitda), adjustments: signedMoney(adjustmentTotal(ttm)), normalized: money(ttmEbitda + adjustmentTotal(ttm)) }
      : null,
    earningsTable: 'Table 3',
    cashProof: cp.engagement ? { status: cp.engagement.status, lockedAt: cp.engagement.lockedAt } : null,
    openItems,
    signer: tracker?.engagementPartner || tracker?.teamLeadName || '[Engagement partner]',
  };

  return renumberTables({
    reportDate: input.reportDate,
    companyName: input.company.name,
    cover: {
      reportDate: monthDayYear(input.reportDate),
      preparedFor: tracker?.preparedFor || tracker?.lenderName || '',
      subjectBusiness: input.company.name,
      proposedBorrower: tracker?.proposedBorrower || '',
      engagementLetterDate: dateOnly(tracker?.engagementLetterDate ?? null) || '',
      sbaLoanNumber: tracker?.sbaLoanNumber || '',
      sellerDocumentsReceived: tracker?.sellerDocumentsComplete ? 'Yes' : 'No',
      periodsUnderReview: periods.map((p) => p.label).join(', '),
      transactionType: tracker?.transactionType || tracker?.engagementType || '',
      businessPurchasePrice: tracker?.businessPurchasePrice || '',
      preparedUnder: tracker?.preparedUnder || '',
      modulesEngaged: tracker?.modulesEngaged || 'Quality of Earnings; Cash Proof',
      engagementPartner: tracker?.engagementPartner || tracker?.teamLeadName || '',
    },
    disclosures: {
      id: 'disclosures',
      title: 'Company disclosures',
      columns: ['Disclosure', 'Status', 'Explanation'],
      numeric: [],
      nowrap: [1],
      rows: DISCLOSURE_ITEMS.map((item) => {
        const value = normalizeDisclosureValue(input.disclosures[item.key]);
        return { cells: [item.label, value.status === 'YES' ? 'Yes' : 'None', value.notes.trim() || NONE] };
      }),
    },
    letter,
    periods: periods.map((p) => ({ key: p.key, label: p.label })),
    sections: numberFigures([
      { id: 'sba-intro', title: 'Introduction', narrative: introduction, tables: [] },
      { id: 'sba-background', title: '1. Company background and market position', narrative: backgroundNarrative, tables: competitors },
      {
        id: 'sba-1',
        title: '2. Engagement Summary',
        tables: [
          { id: 'engagement', title: 'Engagement', hideTitle: true, columns: ['Engagement item', 'Detail'], numeric: [], rows: engagementRows },
          { id: 'glossary', title: 'Glossary of terms', columns: ['Other terms', 'Definition'], numeric: [], nowrap: [0], rows: GLOSSARY.map(([term, definition]) => ({ cells: [term, definition] })) },
          {
            id: 'disclosures',
            title: 'Company disclosures',
            columns: ['Disclosure', 'Status', 'Explanation'],
            numeric: [],
            nowrap: [1],
            rows: DISCLOSURE_ITEMS.map((item) => {
              const value = normalizeDisclosureValue(input.disclosures[item.key]);
              return { cells: [item.label, value.status === 'YES' ? 'Yes' : 'None', value.notes.trim() || NONE] };
            }),
          },
        ],
      },
      { id: 'sba-mda', title: '3. Management discussion and analysis', narrative: mdaNarrative, tables: [] },
      {
        id: 'sba-3',
        title: '4. Financial source reconciliation',
        tables: [sourceReconciliation],
        discussion: { title: discussionOf(sourceReconciliation), paragraphs: reconciliationDiscussion },
      },
      { id: 'sba-2', title: '5. Credit summary', tables: [creditSummary], discussion: { title: discussionOf(creditSummary), paragraphs: creditDiscussion } },
      {
        id: 'sba-4',
        title: '6. Earnings normalization',
        narrative: normalizationNarrative,
        tables: [normalization],
        figures: present([bridgeFigure]),
        groups: [
          {
            tableId: normalization.id,
            figureIds: present([bridgeFigure]).map((f) => f.id),
            discussion: { title: discussionOf(normalization), paragraphs: normalizationDiscussion },
          },
        ],
      },
      {
        id: 'sba-financials',
        title: '7. Financial executive summary',
        tables: [incomeSummary, balanceSummary],
        figures: present([monthlyTrendFigure, costMixFigure]),
        groups: [
          {
            tableId: incomeSummary.id,
            figureIds: present([monthlyTrendFigure, costMixFigure]).map((f) => f.id),
            discussion: {
              title: discussionOf(incomeSummary),
              findings: incomeFindings,
              paragraphs: financialDiscussion.filter((p) => financialHeadings.has(p.heading)),
            },
          },
          {
            tableId: balanceSummary.id,
            figureIds: [],
            discussion: {
              title: discussionOf(balanceSummary),
              findings: balanceFindings,
              paragraphs: financialDiscussion.filter((p) => !financialHeadings.has(p.heading)),
            },
          },
        ],
      },
      {
        id: 'sba-quality',
        title: '8. Quality of earnings indicators',
        tables: qualityGroups.map((group) => group.table),
        figures: present(qualityGroups.map((group) => group.figure)),
        groups: qualityGroups.map(({ table, figure, heading }) => {
          const paragraphs = qualityDiscussion.filter((p) => p.heading === heading).map((p) => ({ ...p, heading: '' }));
          return {
            tableId: table.id,
            figureIds: figure ? [figure.id] : [],
            discussion: paragraphs.length ? { title: discussionOf(table), paragraphs } : undefined,
          };
        }),
      },
      {
        id: 'sba-5',
        title: '9. Cash Proof',
        tables: [receiptsBridge, disbursementsBridge, coverage],
        groups: [
          [receiptsBridge, receiptsFindings],
          [disbursementsBridge, expenseFindings],
          [coverage, coverageFindings],
        ].map(([table, findings]) => ({
          tableId: (table as SbaTable).id,
          figureIds: [],
          discussion: { title: discussionOf(table as SbaTable), findings: findings as string[], paragraphs: [] },
        })),
      },
      { id: 'sba-6', title: '10. Post-close earnings sustainability', tables: [sustainability] },
      { id: 'sba-ab', title: 'Exhibits A and B. Source register and financial controls', tables: [sourceRegister, historicalControls] },
      { id: 'sba-cd', title: 'Exhibits C and D. Adjustments and statement coverage', tables: [adjustmentRegister, statementTotals, statementActivity, tieOuts] },
      { id: 'sba-ef', title: 'Exhibits E and F. Receipts and disbursements', tables: [receiptsControls, expenseControls] },
      { id: 'sba-g', title: 'Exhibit G. Exceptions and procedures', tables: [exceptionSummary, matching, exceptionLog] },
      { id: 'sba-h', title: 'Exhibit H. Operating evidence', tables: [operatingEvidence] },
      { id: 'sba-i', title: 'Exhibit I. Assumptions and limiting conditions', narrative: limitingNarrative, tables: [] },
    ]),
  });
}

/** Tables are titled in report order; an omitted table closes the gap here, including in-text "Table N" references. */
function renumberTables(report: SbaQoeReport): SbaQoeReport {
  const numbers = new Map<string, string>();
  for (const section of report.sections) {
    for (const table of section.tables) {
      const match = /^Table (\d+)\./.exec(table.title);
      if (match && !numbers.has(match[1])) numbers.set(match[1], String(numbers.size + 1));
    }
  }
  if ([...numbers].every(([from, to]) => from === to)) return report;
  const rewrite = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/\bTable (\d+)\b/g, (whole, n: string) => (numbers.has(n) ? `Table ${numbers.get(n)}` : whole));
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, rewrite(v)]));
    return value;
  };
  return rewrite(report) as SbaQoeReport;
}

function numberFigures(sections: SbaSection[]): SbaSection[] {
  let n = 0;
  return sections.map((section) =>
    section.figures ? { ...section, figures: section.figures.map((figure) => ({ ...figure, title: `Figure ${(n += 1)}. ${figure.title}` })) } : section,
  );
}

function monthDayYear(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

type MarginChange = 'up' | 'down' | 'held';

/** Margins in percentage points; moves under 0.05 points read as unchanged. */
function marginChange(from: number, to: number): MarginChange {
  if (Math.abs(to - from) < 0.05) return 'held';
  return to > from ? 'up' : 'down';
}

function earningsDriver(ebitdaMargin: Exclude<MarginChange, 'held'>, grossMargin: MarginChange | null): string {
  if (ebitdaMargin === 'up') {
    if (grossMargin === 'down') return 'Operating expenses grew more slowly than gross profit, which more than offset the lower gross margin.';
    if (grossMargin === 'up') return 'The wider gross margin carried through to earnings.';
    return 'Operating expenses grew more slowly than gross profit.';
  }
  if (grossMargin === 'up') return 'Operating expenses grew faster than gross profit, which more than offset the wider gross margin.';
  if (grossMargin === 'down') return 'The lower gross margin carried through to earnings.';
  return 'Operating expenses grew faster than gross profit.';
}

function describeAdjustment(entry: { bucket: SdeBucket; label: string }, amount: number): string {
  const label = entry.label.toLowerCase();
  const value = money(Math.abs(amount));
  if (entry.bucket === 'NON_RECURRING') return amount >= 0 ? `${value} of ${label} treated as non-recurring` : `${value} deducted for ${label}`;
  if (entry.bucket === 'PERSONAL') return amount >= 0 ? `${value} of ${label} added back as personal or discretionary` : `${value} deducted for ${label}`;
  if (entry.bucket === 'ONE_TIME_REVENUE') return amount <= 0 ? `${value} of ${label} removed as one-time revenue` : `${value} of ${label} added back`;
  return amount >= 0 ? `${value} of ${label} added back` : `${value} deducted for ${label}`;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const numberWord = (n: number) => NUMBER_WORDS[n] ?? String(n);

function joinAnd(items: string[]): string {
  if (items.length <= 2) return items.join(' and ');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function longMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', timeZone: 'UTC' });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function shortDate(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return `${m}/${d}/${String(y).slice(2)}`;
}

function accountingSystemLabel(system: string | null): string {
  const value = String(system || '').trim();
  if (!value) return 'Accounting-system';
  if (value === 'QUICKBOOKS') return 'QuickBooks Online';
  if (value === 'CSV_FILE') return 'Uploaded trial balance';
  return value
    .toLowerCase()
    .split('_')
    .map(capitalize)
    .join(' ');
}
