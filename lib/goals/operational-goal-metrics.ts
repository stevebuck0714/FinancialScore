export type OperationalGoalType = 'percentage' | 'days';

/** Which side of the goal counts as meeting it. */
export type GoalDirection = 'at-most' | 'at-least';

export type OperationalGoalSection = 'Accounts Receivable' | 'Accounts Payable' | 'Cash Management' | 'Inventory Management';

export type OperationalGoalRow = {
  key: string;
  label: string;
  section: OperationalGoalSection;
  goalType: OperationalGoalType;
  direction: GoalDirection;
  format: (value: number) => string;
  /** One value per month in `monthDates`; 0 when the month has no data. */
  values: number[];
  /** Whether each month in `values` had source data. */
  hasData: boolean[];
  avg: number;
  months: string[];
};

type AgingRecord = {
  snapshotDate: string | Date;
  totalAR?: number;
  totalAP?: number;
  current?: number;
  days1to30?: number;
  days31to60?: number;
  days61to90?: number;
  days90plus?: number;
};

export type OperationalGoalSourceData = {
  arAging: AgingRecord[];
  apAging: AgingRecord[];
  cash: Array<{ snapshotDate: string | Date; cashBalance?: number }>;
  inventory: Array<{ snapshotDate: string | Date; assetValue?: number }>;
};

export const OPERATIONAL_GOAL_DIRECTIONS: Record<string, GoalDirection> = {
  ar_current_pct: 'at-least',
  ar_over30_pct: 'at-most',
  ar_over90_pct: 'at-most',
  days_receivables: 'at-most',
  ap_current_pct: 'at-least',
  ap_over30_pct: 'at-most',
  ap_over90_pct: 'at-most',
  days_payables: 'at-most',
  total_cash: 'at-least',
  inventory_value: 'at-most',
  days_inventory: 'at-most',
};

const PERCENT_OF_ASSETS_GOAL_KEYS = ['total_cash', 'inventory_value'];

export function utcMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Last `count` completed calendar months, oldest first. The current month is skipped because it is incomplete. */
export function lastCompletedMonthDates(count = 6, now = new Date()): Date[] {
  const months: Date[] = [];
  for (let i = count; i >= 1; i--) {
    months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)));
  }
  return months;
}

export function monthDateLabel(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

export function computeDaysOutstanding(sortedMonthly: any[], index: number): { daysAR: number; daysInv: number; daysAP: number } {
  const cur = sortedMonthly[index];
  if (!cur) return { daysAR: 0, daysInv: 0, daysAP: 0 };

  const window = sortedMonthly.slice(Math.max(0, index - 11), index + 1);
  const ltmCogs = window.reduce((sum, row) => sum + (Number(row.cogsTotal) || 0), 0);
  const ltmSales = window.reduce((sum, row) => sum + (Number(row.revenue) || 0), 0);
  const yearAgo = index >= 12 ? sortedMonthly[index - 12] : cur;
  const avgInventory = ((Number(cur.inventory) || 0) + (Number(yearAgo.inventory) || 0)) / 2;
  const avgAr = ((Number(cur.ar) || 0) + (Number(yearAgo.ar) || 0)) / 2;
  const avgAp = ((Number(cur.ap) || 0) + (Number(yearAgo.ap) || 0)) / 2;
  const invTurnover = avgInventory > 0 ? ltmCogs / avgInventory : 0;
  const arTurnover = avgAr > 0 ? ltmSales / avgAr : 0;
  const apTurnover = avgAp > 0 ? ltmCogs / avgAp : 0;

  return {
    daysInv: invTurnover > 0 ? 365 / invTurnover : 0,
    daysAR: arTurnover > 0 ? 365 / arTurnover : 0,
    daysAP: apTurnover > 0 ? 365 / apTurnover : 0,
  };
}

export function percentOfAssets(amount: number, totalAssets: number): number {
  return totalAssets > 0 ? (amount / totalAssets) * 100 : 0;
}

export function sanitizeOperationalGoals(goals: { [key: string]: number } | null | undefined): { [key: string]: number } {
  if (!goals || typeof goals !== 'object') return {};
  const next = { ...goals };
  for (const key of PERCENT_OF_ASSETS_GOAL_KEYS) {
    const value = Number(next[key]);
    if (!Number.isFinite(value) || value <= 0 || value > 100) {
      delete next[key];
    }
  }
  return next;
}

const formatPct = (v: number) => `${(Number.isNaN(v) ? 0 : v).toFixed(1)}%`;
const formatDays = (v: number) => `${Math.round(v)}d`;

function average(values: number[]): number {
  return values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;
}

/** Builds every Operational Goals row exactly as the Goals page shows it. */
export function buildOperationalGoalRows(params: {
  monthDates: Date[];
  source: OperationalGoalSourceData;
  monthly: any[];
}): {
  arRows: OperationalGoalRow[];
  apRows: OperationalGoalRow[];
  cashRows: OperationalGoalRow[];
  inventoryRows: OperationalGoalRow[];
} {
  const { monthDates, source } = params;
  const months = monthDates.map(monthDateLabel);
  const monthKeys = monthDates.map(utcMonthKey);

  const row = (
    key: string,
    label: string,
    section: OperationalGoalSection,
    goalType: OperationalGoalType,
    values: number[],
    hasData: boolean[]
  ): OperationalGoalRow => ({
    key,
    label,
    section,
    goalType,
    direction: OPERATIONAL_GOAL_DIRECTIONS[key] || 'at-most',
    format: goalType === 'days' ? formatDays : formatPct,
    values,
    hasData,
    avg: average(values),
    months,
  });

  const latestRecordByMonth = (records: AgingRecord[]) =>
    (records || []).reduce((acc: Record<string, AgingRecord>, r) => {
      const snapshot = new Date(r.snapshotDate);
      const key = utcMonthKey(snapshot);
      if (!acc[key] || snapshot > new Date(acc[key].snapshotDate)) acc[key] = r;
      return acc;
    }, {});

  const agingRows = (
    records: AgingRecord[],
    totalKey: 'totalAR' | 'totalAP',
    prefix: 'ar' | 'ap',
    section: OperationalGoalSection
  ) => {
    const byMonth = latestRecordByMonth(records);
    const total = (r: AgingRecord) => Number(r[totalKey]) || 0;
    const metrics: Array<{ key: string; label: string; getValue: (r: AgingRecord) => number }> = [
      {
        key: `${prefix}_current_pct`,
        label: `${prefix.toUpperCase()} Current %`,
        getValue: (r) => (total(r) > 0 ? ((Number(r.current) || 0) / total(r)) * 100 : 0),
      },
      {
        key: `${prefix}_over30_pct`,
        label: `${prefix.toUpperCase()} Over 30 Days %`,
        getValue: (r) =>
          total(r) > 0
            ? (((Number(r.days1to30) || 0) + (Number(r.days31to60) || 0) + (Number(r.days61to90) || 0) + (Number(r.days90plus) || 0)) / total(r)) * 100
            : 0,
      },
      {
        key: `${prefix}_over90_pct`,
        label: `${prefix.toUpperCase()} Over 90 Days %`,
        getValue: (r) => (total(r) > 0 ? ((Number(r.days90plus) || 0) / total(r)) * 100 : 0),
      },
    ];
    return metrics.map((metric) => {
      const records = monthKeys.map((key) => byMonth[key]);
      return row(
        metric.key,
        metric.label,
        section,
        'percentage',
        records.map((r) => (r ? metric.getValue(r) : 0)),
        records.map((r) => Boolean(r) && total(r as AgingRecord) > 0)
      );
    });
  };

  const amountByMonth = (records: any[], amountKey: string) =>
    (records || []).reduce((acc: Record<string, number>, record: any) => {
      const snapshot = new Date(record.snapshotDate);
      if (Number.isNaN(snapshot.getTime())) return acc;
      const key = utcMonthKey(snapshot);
      acc[key] = (acc[key] || 0) + (Number(record[amountKey]) || 0);
      return acc;
    }, {});
  const opCashByMonth = amountByMonth(source.cash, 'cashBalance');
  const opInventoryByMonth = amountByMonth(source.inventory, 'assetValue');

  const sortedMonthly = [...(params.monthly || [])]
    .map((r) => ({ row: r, date: new Date(r.date || r.monthDate || r.month) }))
    .filter((item) => !Number.isNaN(item.date.getTime()))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const sortedMonthlyRows = sortedMonthly.map((item) => item.row);
  const monthlyIndexByKey: Record<string, number> = {};
  const financialByMonthKey: Record<string, any> = {};
  sortedMonthly.forEach((item, index) => {
    monthlyIndexByKey[utcMonthKey(item.date)] = index;
    financialByMonthKey[utcMonthKey(item.date)] = item.row;
  });

  const percentOfAssetsRow = (
    key: string,
    label: string,
    section: OperationalGoalSection,
    field: 'cash' | 'inventory',
    operationalByMonth: Record<string, number>
  ) => {
    const values: number[] = [];
    const hasData: boolean[] = [];
    monthKeys.forEach((key) => {
      const totalAssets = Number(financialByMonthKey[key]?.totalAssets) || 0;
      const statementAmount = Number(financialByMonthKey[key]?.[field]) || 0;
      const amount = statementAmount || operationalByMonth[key] || 0;
      values.push(percentOfAssets(amount, totalAssets));
      hasData.push(totalAssets > 0);
    });
    return row(key, label, section, 'percentage', values, hasData);
  };

  const daysByMonth = monthKeys.map((key) => {
    const index = monthlyIndexByKey[key];
    if (index == null) return null;
    return computeDaysOutstanding(sortedMonthlyRows, index);
  });
  const daysRow = (key: string, label: string, section: OperationalGoalSection, field: 'daysAR' | 'daysInv' | 'daysAP') => {
    const values = daysByMonth.map((d) => (d ? d[field] : 0));
    return row(key, label, section, 'days', values, values.map((v) => v > 0));
  };

  return {
    arRows: [
      ...agingRows(source.arAging, 'totalAR', 'ar', 'Accounts Receivable'),
      daysRow('days_receivables', "Days' Receivables", 'Accounts Receivable', 'daysAR'),
    ],
    apRows: [
      ...agingRows(source.apAging, 'totalAP', 'ap', 'Accounts Payable'),
      daysRow('days_payables', "Days' Payables", 'Accounts Payable', 'daysAP'),
    ],
    cashRows: [percentOfAssetsRow('total_cash', 'Cash % of Assets', 'Cash Management', 'cash', opCashByMonth)],
    inventoryRows: [
      percentOfAssetsRow('inventory_value', 'Inventory % of Assets', 'Inventory Management', 'inventory', opInventoryByMonth),
      daysRow('days_inventory', "Days' Inventory", 'Inventory Management', 'daysInv'),
    ],
  };
}

/** Loads the monthly AR/AP/cash/inventory snapshots behind Operational Goals for the given completed months. */
export async function fetchOperationalGoalSourceData(
  companyId: string,
  monthDates: Date[],
  timeoutMs = 15000
): Promise<{ data: OperationalGoalSourceData; failedCount: number; totalCount: number }> {
  const first = monthDates[0];
  const last = monthDates[monthDates.length - 1];
  const startDate = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1));
  const endDate = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  const params = new URLSearchParams({
    companyId,
    frequency: 'monthly',
    startDate: startDate.toISOString().split('T')[0],
    endDate: endDate.toISOString().split('T')[0],
  });

  const fetchType = async (type: string) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`/api/operational-data?${params}&type=${type}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`${type} request failed (${response.status})`);
      return await response.json();
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const results = await Promise.allSettled([
    fetchType('ar-aging'),
    fetchType('ap-aging'),
    fetchType('cash'),
    fetchType('inventory'),
  ]);
  const records = (result: PromiseSettledResult<any>) =>
    result.status === 'fulfilled' && Array.isArray(result.value?.records) ? result.value.records : [];
  return {
    data: {
      arAging: records(results[0]),
      apAging: records(results[1]),
      cash: records(results[2]),
      inventory: records(results[3]),
    },
    failedCount: results.filter((result) => result.status === 'rejected').length,
    totalCount: results.length,
  };
}
