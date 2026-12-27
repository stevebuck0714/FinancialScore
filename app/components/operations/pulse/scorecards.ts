import type { GoalCategory } from '@/lib/master-data-store';
import type { GoalDirection, OperationalGoalRow } from '@/lib/goals/operational-goal-metrics';
import type { RatioTrendPoint } from '@/app/utils/ratio-trend-data';
import { KPI_RATIO_GROUPS, isWorseThanBenchmark } from '@/app/utils/kpi-ratio-definitions';
import { getBenchmarkValue } from '@/app/utils/data-processing';

export type ScorecardPoint = {
  label: string;
  value: number | null;
  /** Month missed the goal or was worse than the benchmark. */
  flagged: boolean;
};

export type GoalMiss = {
  key: string;
  label: string;
  goalPage: 'Expense Goals' | 'Operational Goals';
  section: string;
  goal: number;
  direction: GoalDirection;
  format: (value: number) => string;
  points: ScorecardPoint[];
  latestLabel: string;
  latestValue: number;
  missedMonths: number;
  monthsWithData: number;
  /** Size of the latest miss relative to the goal, for sorting. */
  relativeGap: number;
};

export type KpiAlert = {
  key: string;
  label: string;
  group: string;
  benchmark: number;
  formatValue: (value: number) => string;
  benchmarkDisplay: string;
  worseIf: 'lower' | 'higher';
  points: ScorecardPoint[];
  latestLabel: string;
  latestValue: number;
  worseMonths: number;
  monthsWithData: number;
  relativeGap: number;
};

const misses = (value: number, goal: number, direction: GoalDirection) =>
  direction === 'at-most' ? value > goal : value < goal;

function toGoalMiss(params: {
  key: string;
  label: string;
  goalPage: GoalMiss['goalPage'];
  section: string;
  goal: number;
  direction: GoalDirection;
  format: (value: number) => string;
  months: string[];
  values: number[];
  hasData: boolean[];
}): GoalMiss | null {
  const { goal, direction, values, hasData, months } = params;
  const lastIndex = values.length - 1;
  if (lastIndex < 0 || !hasData[lastIndex]) return null;
  const latestValue = values[lastIndex];
  if (!misses(latestValue, goal, direction)) return null;

  const points = values.map((value, i) => ({
    label: months[i],
    value: hasData[i] ? value : null,
    flagged: hasData[i] && misses(value, goal, direction),
  }));
  return {
    key: params.key,
    label: params.label,
    goalPage: params.goalPage,
    section: params.section,
    goal,
    direction,
    format: params.format,
    points,
    latestLabel: months[lastIndex],
    latestValue,
    missedMonths: points.filter((p) => p.flagged).length,
    monthsWithData: points.filter((p) => p.value != null).length,
    relativeGap: Math.abs(latestValue - goal) / Math.max(Math.abs(goal), 0.0001),
  };
}

const formatPct = (v: number) => `${(Number.isFinite(v) ? v : 0).toFixed(1)}%`;

/** Goals from both Goals pages whose latest closed month misses the goal. */
export function buildGoalMisses(params: {
  expenseCategories: GoalCategory[];
  expenseMonths: string[];
  expenseGoals: Record<string, number>;
  operationalRows: OperationalGoalRow[];
  operationalGoals: Record<string, number>;
}): GoalMiss[] {
  const result: GoalMiss[] = [];

  for (const category of params.expenseCategories) {
    const goal = Number(params.expenseGoals[category.key]);
    if (!Number.isFinite(goal) || goal <= 0) continue;
    const values = category.monthlyPercentages.map((mp) => (Number.isFinite(mp.percentage) ? mp.percentage : 0));
    const miss = toGoalMiss({
      key: `expense:${category.key}`,
      label: `${category.label} % of Revenue`,
      goalPage: 'Expense Goals',
      section: category.category === 'COGS' ? 'COGS' : 'Operating Expenses',
      goal,
      direction: 'at-most',
      format: formatPct,
      months: params.expenseMonths,
      values,
      hasData: values.map(() => true),
    });
    if (miss) result.push(miss);
  }

  for (const row of params.operationalRows) {
    const goal = Number(params.operationalGoals[row.key]);
    if (!Number.isFinite(goal) || goal <= 0) continue;
    const miss = toGoalMiss({
      key: `operational:${row.key}`,
      label: row.label,
      goalPage: 'Operational Goals',
      section: row.section,
      goal,
      direction: row.direction,
      format: row.format,
      months: row.months,
      values: row.values,
      hasData: row.hasData,
    });
    if (miss) result.push(miss);
  }

  return result.sort((a, b) => b.relativeGap - a.relativeGap);
}

function trendMonthLabel(month: string): string {
  const [mm, yyyy] = month.split('-').map(Number);
  if (!Number.isFinite(mm) || !Number.isFinite(yyyy)) return month;
  return new Date(Date.UTC(yyyy, mm - 1, 1)).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
}

/** KPI Dashboard ratios whose latest closed month is worse than the industry benchmark. */
export function buildKpiAlerts(params: {
  trendData: RatioTrendPoint[];
  benchmarks: any[];
  months?: number;
}): KpiAlert[] {
  const recent = params.trendData.slice(-(params.months ?? 12));
  if (recent.length === 0) return [];
  const latest = recent[recent.length - 1];
  const result: KpiAlert[] = [];

  for (const group of KPI_RATIO_GROUPS) {
    for (const def of group.rows) {
      const rawBenchmark = getBenchmarkValue(params.benchmarks, def.metricName);
      if (rawBenchmark == null || !Number.isFinite(Number(rawBenchmark))) continue;
      const latestValue = latest[def.valueKey] as number | null;
      if (latestValue == null || !Number.isFinite(latestValue)) continue;
      const worse = (value: number | null) =>
        isWorseThanBenchmark(value, rawBenchmark, def.worseIf, def.companyIsDecimalPercent, 0);
      if (!worse(latestValue)) continue;

      const benchmark = def.companyIsDecimalPercent ? Number(rawBenchmark) / 100 : Number(rawBenchmark);
      const points = recent.map((point) => {
        const value = point[def.valueKey] as number | null;
        const valid = value != null && Number.isFinite(value);
        return { label: trendMonthLabel(point.month), value: valid ? value : null, flagged: valid && worse(value) };
      });
      result.push({
        key: def.valueKey,
        label: def.name,
        group: group.title,
        benchmark,
        formatValue: def.formatValue,
        benchmarkDisplay: (def.formatBenchmark || def.formatValue)(Number(rawBenchmark)),
        worseIf: def.worseIf,
        points,
        latestLabel: trendMonthLabel(latest.month),
        latestValue,
        worseMonths: points.filter((p) => p.flagged).length,
        monthsWithData: points.filter((p) => p.value != null).length,
        relativeGap: Math.abs(latestValue - benchmark) / Math.max(Math.abs(benchmark), 0.0001),
      });
    }
  }

  return result.sort((a, b) => b.relativeGap - a.relativeGap);
}
