const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function sumExpenseBreakdown(row: unknown, keyword: string): number {
  const breakdown = (row as { expenseBreakdown?: unknown } | null)?.expenseBreakdown;
  if (!breakdown || typeof breakdown !== 'object') return 0;
  let total = 0;
  for (const [key, value] of Object.entries(breakdown as Record<string, unknown>)) {
    if (normalize(key).includes(keyword)) total += Number(value) || 0;
  }
  return total;
}

/**
 * Splits each month's D&A the same way the Quality of Earnings EBITDA does:
 * depreciation comes from expense-breakdown accounts named "depreciation" when the
 * trailing 12 months have any, otherwise from the depreciationAmortization field;
 * amortization comes from accounts named "amortization". Keeping one rule means
 * cash-flow EBITDA reconciles to reported EBITDA.
 */
export function buildDepreciationSplitter(rows: unknown[]): (row: unknown) => { depreciation: number; amortization: number } {
  const useDepreciationBreakdown = rows.slice(-12).reduce<number>((sum, row) => sum + sumExpenseBreakdown(row, 'depreciation'), 0) > 0;
  return (row) => ({
    depreciation: useDepreciationBreakdown
      ? sumExpenseBreakdown(row, 'depreciation')
      : Number((row as { depreciationAmortization?: unknown } | null)?.depreciationAmortization) || 0,
    amortization: sumExpenseBreakdown(row, 'amortization'),
  });
}

/**
 * Maintenance CapEx is proxied by depreciation only (amortization of acquired
 * intangibles is not a reinvestment need). Reported CapEx is floored at zero so
 * asset disposals cannot inflate the gap.
 */
export function maintenanceCapexFromTtm(ttmDepreciation: number, ttmReportedCapex: number) {
  const reportedCapex = Math.max(0, ttmReportedCapex);
  const maintenanceCapexEstimate = Math.max(ttmDepreciation, reportedCapex);
  return { reportedCapex, maintenanceCapexEstimate, capexGap: Math.max(0, maintenanceCapexEstimate - reportedCapex) };
}
