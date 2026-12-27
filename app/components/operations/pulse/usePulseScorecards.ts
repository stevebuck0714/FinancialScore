'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMasterData } from '@/lib/master-data-store';
import {
  OPERATIONAL_GOAL_DIRECTIONS,
  buildOperationalGoalRows,
  fetchOperationalGoalSourceData,
  lastCompletedMonthDates,
  sanitizeOperationalGoals,
  type OperationalGoalSourceData,
} from '@/lib/goals/operational-goal-metrics';
import { buildRatioTrendData } from '@/app/utils/ratio-trend-data';
import type { MonthlyDataRow } from '@/app/types';
import { buildGoalMisses, buildKpiAlerts, type GoalMiss, type KpiAlert } from './scorecards';

function positiveGoals(raw: unknown, allowedKeys?: Set<string>): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, number> = {};
  Object.entries(raw as Record<string, unknown>).forEach(([key, value]) => {
    if (allowedKeys && !allowedKeys.has(key)) return;
    const n = Number(value);
    if (typeof value === 'number' && Number.isFinite(n) && n > 0) result[key] = n;
  });
  return result;
}

const OPERATIONAL_GOAL_KEYS = new Set(Object.keys(OPERATIONAL_GOAL_DIRECTIONS));

export type PulseScorecards = {
  goalMisses: GoalMiss[];
  goalsLoading: boolean;
  goalCount: number;
  goalsNote: string | null;
  kpiAlerts: KpiAlert[];
  kpisLoading: boolean;
  hasBenchmarks: boolean;
  hasKpiHistory: boolean;
};

export function usePulseScorecards(params: {
  companyId: string;
  operationalGoalsSnapshot: Record<string, any>;
  benchmarks: any[];
  prefetchedMonthly?: any[];
}): PulseScorecards {
  const { companyId, benchmarks } = params;
  const { data: masterGoals, monthlyData, loading: masterLoading } = useMasterData(companyId);

  const [expenseGoalsResult, setExpenseGoalsResult] = useState<{ companyId: string; goals: Record<string, number> } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/expense-goals?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => positiveGoals(data?.success ? data.goals : null))
      .catch(() => ({}))
      .then((goals) => {
        if (!cancelled) setExpenseGoalsResult({ companyId, goals });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);
  const expenseGoalsLoading = expenseGoalsResult?.companyId !== companyId;
  const expenseGoals = useMemo(
    () => (expenseGoalsResult?.companyId === companyId ? expenseGoalsResult.goals : {}),
    [expenseGoalsResult, companyId]
  );

  const operationalGoals = useMemo(
    () => positiveGoals(sanitizeOperationalGoals(params.operationalGoalsSnapshot), OPERATIONAL_GOAL_KEYS),
    [params.operationalGoalsSnapshot]
  );
  const hasOperationalGoals = Object.keys(operationalGoals).length > 0;

  const monthDates = useMemo(() => lastCompletedMonthDates(6), []);
  const [operationalResult, setOperationalResult] = useState<{
    companyId: string;
    data: OperationalGoalSourceData | null;
    failedCount: number;
  } | null>(null);
  useEffect(() => {
    if (!hasOperationalGoals) return;
    let cancelled = false;
    fetchOperationalGoalSourceData(companyId, monthDates)
      .then(({ data, failedCount }) => ({ data, failedCount }))
      .catch(() => ({ data: null, failedCount: 4 }))
      .then((result) => {
        if (!cancelled) setOperationalResult({ companyId, ...result });
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, hasOperationalGoals, monthDates]);
  const currentOperational = hasOperationalGoals && operationalResult?.companyId === companyId ? operationalResult : null;
  const operationalLoading = hasOperationalGoals && !currentOperational;
  const operationalSource = currentOperational?.data ?? null;
  const operationalFailed = currentOperational?.failedCount ?? 0;

  const monthly = useMemo(() => {
    if (Array.isArray(params.prefetchedMonthly) && params.prefetchedMonthly.length > 0) return params.prefetchedMonthly;
    return Array.isArray(monthlyData) ? (monthlyData as any[]) : [];
  }, [params.prefetchedMonthly, monthlyData]);

  const goalMisses = useMemo(() => {
    const operationalRows = operationalSource
      ? (() => {
          const rows = buildOperationalGoalRows({ monthDates, source: operationalSource, monthly });
          return [...rows.arRows, ...rows.apRows, ...rows.cashRows, ...rows.inventoryRows];
        })()
      : [];
    return buildGoalMisses({
      expenseCategories: [...(masterGoals?.cogsCategories || []), ...(masterGoals?.expenseCategories || [])],
      expenseMonths: (masterGoals?.last6Months || []).map((m) => m.month),
      expenseGoals,
      operationalRows,
      operationalGoals,
    });
  }, [masterGoals, expenseGoals, operationalSource, operationalGoals, monthDates, monthly]);

  const trendData = useMemo(() => buildRatioTrendData(monthly as MonthlyDataRow[]), [monthly]);
  const kpiAlerts = useMemo(() => buildKpiAlerts({ trendData, benchmarks: benchmarks || [] }), [trendData, benchmarks]);

  const goalCount = Object.keys(expenseGoals).length + Object.keys(operationalGoals).length;
  const goalsNote =
    operationalFailed > 0 && hasOperationalGoals
      ? 'Some operational data could not be loaded, so a few Operational Goals may not be checked.'
      : null;

  return {
    goalMisses,
    goalsLoading: expenseGoalsLoading || masterLoading || operationalLoading,
    goalCount,
    goalsNote,
    kpiAlerts,
    kpisLoading: masterLoading && monthly.length === 0,
    hasBenchmarks: Array.isArray(benchmarks) && benchmarks.length > 0,
    hasKpiHistory: trendData.length > 0,
  };
}
