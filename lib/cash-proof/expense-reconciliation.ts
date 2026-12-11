import { fiscalPeriodGroups, prevMonth, type RevenueReconciliationStatus } from './revenue-reconciliation';

/**
 * Stored in the same table as deposits-to-revenue adjustments, so every key carries the `DISB_` prefix
 * that keeps the two proofs apart.
 */
export type ExpenseAdjustmentCategory =
  | 'DISB_TRANSFER_OUT'
  | 'DISB_LOAN_PAYMENTS'
  | 'DISB_OWNER_DRAWS'
  | 'DISB_ASSET_PURCHASES'
  | 'DISB_INCOME_TAXES'
  | 'DISB_SALES_TAX'
  | 'DISB_CUSTOMER_FUNDS'
  | 'DISB_CUSTOMER_REFUNDS'
  | 'DISB_LOANS_TO_OTHERS'
  | 'DISB_OTHER_NON_OPERATING'
  | 'DISB_PAID_OUTSIDE_ACCOUNTS';

/** `sign` is how the amount moves cash disbursements toward operating costs. */
export const EXPENSE_ADJUSTMENT_CATEGORIES: Record<ExpenseAdjustmentCategory, { label: string; sign: -1 | 1; help: string }> = {
  DISB_TRANSFER_OUT: { label: 'Transfers between company accounts', sign: -1, help: 'Money moved out to another company bank account.' },
  DISB_LOAN_PAYMENTS: { label: 'Loan and line of credit payments (principal and interest)', sign: -1, help: 'Debt service; interest is below EBITDA.' },
  DISB_OWNER_DRAWS: { label: 'Owner draws and distributions', sign: -1, help: 'Money paid to the owner or shareholders outside payroll.' },
  DISB_ASSET_PURCHASES: { label: 'Equipment, vehicle, and other asset purchases', sign: -1, help: 'Capital spending recorded on the balance sheet.' },
  DISB_INCOME_TAXES: { label: 'Income tax payments', sign: -1, help: 'Federal and state income taxes, which are not operating costs.' },
  DISB_SALES_TAX: { label: 'Sales tax remitted', sign: -1, help: 'Sales tax collected from customers and paid to the state.' },
  DISB_CUSTOMER_FUNDS: { label: 'Customer funds paid out (payroll, escrow, trust)', sign: -1, help: 'Client money the business pays out on their behalf.' },
  DISB_CUSTOMER_REFUNDS: { label: 'Customer refunds', sign: -1, help: 'Refunds reduce revenue, not expenses.' },
  DISB_LOANS_TO_OTHERS: { label: 'Loans and advances to owners, officers, or others', sign: -1, help: 'Money lent out and recorded as a receivable.' },
  DISB_OTHER_NON_OPERATING: { label: 'Other non-operating payments', sign: -1, help: 'Anything else paid out that is not an operating cost.' },
  DISB_PAID_OUTSIDE_ACCOUNTS: {
    label: 'Operating costs paid outside the tested accounts',
    sign: 1,
    help: 'Business expenses paid from a personal card, the owner, or an account not in this proof.',
  },
};

export const EXPENSE_ADJUSTMENT_CATEGORY_ORDER = Object.keys(EXPENSE_ADJUSTMENT_CATEGORIES) as ExpenseAdjustmentCategory[];

export const isExpenseAdjustmentCategory = (category: string): category is ExpenseAdjustmentCategory =>
  category in EXPENSE_ADJUSTMENT_CATEGORIES;

/** Expense explanations share the engagement's period-note map with revenue, under this prefix. */
export const EXPENSE_NOTE_PREFIX = 'EXP:';

export type ExpenseBasis = {
  /** Cost of goods sold plus operating expenses, excluding interest and depreciation/amortization. */
  operatingCosts: number;
  payables: number;
  inventory: number;
};

export type ExpenseReconciliationLine = {
  bankDeposits: number;
  missingDeposits: number;
  openingCash: number | null;
  closingCash: number | null;
  disbursements: number | null;
  nonOperating: number;
  addBacks: number;
  operatingDisbursements: number | null;
  payablesChange: number | null;
  inventoryChange: number | null;
  impliedCosts: number | null;
  reportedCosts: number | null;
  /** Reported − implied; negative means the books show less cost than the bank supports. */
  difference: number | null;
  variancePct: number | null;
  byCategory: Partial<Record<ExpenseAdjustmentCategory, number>>;
};

export type ExpenseReconciliationPeriod = ExpenseReconciliationLine & {
  key: string;
  label: string;
  startMonth: string;
  endMonth: string;
  monthCount: number;
  complete: boolean;
  status: RevenueReconciliationStatus;
  note: string | null;
};

export type ExpenseReconciliation = {
  months: Record<string, ExpenseReconciliationLine>;
  periods: ExpenseReconciliationPeriod[];
  total: ExpenseReconciliationPeriod;
  tolerancePct: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function finishLine(
  line: Omit<ExpenseReconciliationLine, 'disbursements' | 'operatingDisbursements' | 'impliedCosts' | 'difference' | 'variancePct'>,
): ExpenseReconciliationLine {
  const disbursements =
    line.openingCash === null || line.closingCash === null ? null : round2(line.openingCash + line.bankDeposits - line.closingCash);
  const operatingDisbursements = disbursements === null ? null : round2(disbursements - line.nonOperating + line.addBacks);
  const impliedCosts =
    operatingDisbursements === null || line.payablesChange === null || line.inventoryChange === null
      ? null
      : round2(operatingDisbursements + line.payablesChange - line.inventoryChange);
  const difference = impliedCosts === null || line.reportedCosts === null ? null : round2(line.reportedCosts - impliedCosts);
  const byCategory: ExpenseReconciliationLine['byCategory'] = {};
  for (const [k, v] of Object.entries(line.byCategory) as Array<[ExpenseAdjustmentCategory, number]>) byCategory[k] = round2(v);
  return {
    ...line,
    bankDeposits: round2(line.bankDeposits),
    nonOperating: round2(line.nonOperating),
    addBacks: round2(line.addBacks),
    payablesChange: line.payablesChange === null ? null : round2(line.payablesChange),
    inventoryChange: line.inventoryChange === null ? null : round2(line.inventoryChange),
    reportedCosts: line.reportedCosts === null ? null : round2(line.reportedCosts),
    disbursements,
    operatingDisbursements,
    impliedCosts,
    difference,
    variancePct: difference !== null && line.reportedCosts ? (difference / Math.abs(line.reportedCosts)) * 100 : null,
    byCategory,
  };
}

/**
 * Disbursements-to-expenses proof:
 *   opening cash + bank deposits − closing cash = cash disbursements
 *   cash disbursements − non-operating payments + costs paid outside the accounts = operating disbursements
 *   operating disbursements + Δ payables − Δ inventory = implied operating costs
 * compared with cost of goods sold plus operating expenses (excluding interest and depreciation), by fiscal year.
 */
export function computeExpenseReconciliation(input: {
  months: string[];
  fiscalYearEndMonth: number;
  tolerancePct: number;
  /** Included accounts only: month → per-account deposit totals, null where the statement figure is missing. */
  depositsByMonth: Record<string, Array<number | null>>;
  /** Total book cash of the included accounts at month-end; must include the month before the period. */
  cashByMonth: Record<string, number | null>;
  adjustments: Array<{ month: string; category: string; amount: number }>;
  /** Must include the month before the period for the opening balances. */
  basisByMonth: Record<string, ExpenseBasis>;
  /** Keyed by fiscal period (`FY2024`), without the note prefix. */
  periodNotes: Record<string, string>;
}): ExpenseReconciliation {
  const { months, fiscalYearEndMonth, tolerancePct, cashByMonth, basisByMonth, periodNotes } = input;
  const cashAt = (month: string) => cashByMonth[month] ?? null;

  const rawLine = (groupMonths: string[]) => {
    let bankDeposits = 0;
    let missingDeposits = 0;
    let nonOperating = 0;
    let addBacks = 0;
    let reportedCosts: number | null = 0;
    const byCategory: ExpenseReconciliationLine['byCategory'] = {};
    const inGroup = new Set(groupMonths);
    for (const month of groupMonths) {
      for (const value of input.depositsByMonth[month] || []) {
        if (value === null) missingDeposits += 1;
        else bankDeposits += value;
      }
      const basis = basisByMonth[month];
      if (!basis) reportedCosts = null;
      else if (reportedCosts !== null) reportedCosts += basis.operatingCosts;
    }
    for (const adj of input.adjustments) {
      if (!inGroup.has(adj.month) || !isExpenseAdjustmentCategory(adj.category)) continue;
      const def = EXPENSE_ADJUSTMENT_CATEGORIES[adj.category];
      if (def.sign < 0) nonOperating += adj.amount;
      else addBacks += adj.amount;
      byCategory[adj.category] = (byCategory[adj.category] || 0) + adj.amount;
    }
    const openingMonth = prevMonth(groupMonths[0]);
    const closingMonth = groupMonths[groupMonths.length - 1];
    const opening = basisByMonth[openingMonth];
    const closing = basisByMonth[closingMonth];
    return finishLine({
      bankDeposits,
      missingDeposits,
      openingCash: cashAt(openingMonth),
      closingCash: cashAt(closingMonth),
      nonOperating,
      addBacks,
      payablesChange: opening && closing ? closing.payables - opening.payables : null,
      inventoryChange: opening && closing ? closing.inventory - opening.inventory : null,
      reportedCosts,
      byCategory,
    });
  };

  const monthLines: Record<string, ExpenseReconciliationLine> = {};
  for (const month of months) monthLines[month] = rawLine([month]);

  const rollUp = (key: string, label: string, groupMonths: string[], complete: boolean): ExpenseReconciliationPeriod => {
    const line = rawLine(groupMonths);
    const note = String(periodNotes[key] || '').trim() || null;
    let status: RevenueReconciliationStatus;
    if (line.missingDeposits > 0) status = 'INCOMPLETE';
    else if (line.difference === null) status = note ? 'EXPLAINED' : 'INCOMPLETE';
    else if (line.variancePct !== null && Math.abs(line.variancePct) <= tolerancePct) status = 'RECONCILED';
    else status = note ? 'EXPLAINED' : 'VARIANCE';
    return {
      ...line,
      key,
      label,
      startMonth: groupMonths[0],
      endMonth: groupMonths[groupMonths.length - 1],
      monthCount: groupMonths.length,
      complete,
      status,
      note,
    };
  };

  const periods = fiscalPeriodGroups(months, fiscalYearEndMonth).map((g) => rollUp(g.key, g.label, g.months, g.complete));
  const total = rollUp('TOTAL', 'Review Period Total', months, true);
  return { months: monthLines, periods, total, tolerancePct };
}
