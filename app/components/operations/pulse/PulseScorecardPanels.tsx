'use client';

import React from 'react';
import PulseMiniChart from './PulseMiniChart';
import type { PulseScorecards } from './usePulseScorecards';

function EmptyState({ message, actionLabel, onAction }: { message: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div
      style={{
        border: '1px solid #e2e8f0',
        borderRadius: '10px',
        padding: '16px',
        background: 'white',
        color: '#475569',
        fontSize: '14px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        flexWrap: 'wrap',
      }}
    >
      <span>{message}</span>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          style={{ fontSize: '13px', fontWeight: 700, color: '#1f70c1', background: 'transparent', border: 'none', cursor: 'pointer' }}
        >
          {actionLabel} ›
        </button>
      )}
    </div>
  );
}

function ScorecardCard({
  title,
  subtitle,
  latestText,
  compareText,
  footer,
  chart,
  onOpen,
}: {
  title: string;
  subtitle: string;
  latestText: string;
  compareText: string;
  footer: string;
  chart: React.ReactNode;
  onOpen: () => void;
}) {
  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 14px', background: 'white', display: 'grid', gap: '6px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: '15px', fontWeight: 700, color: '#0f172a', overflowWrap: 'anywhere' }}>{title}</div>
          <div style={{ fontSize: '12px', color: '#64748b' }}>{subtitle}</div>
        </div>
        <button
          type="button"
          onClick={onOpen}
          style={{ fontSize: '13px', fontWeight: 700, color: '#1f70c1', background: 'transparent', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}
        >
          Open ›
        </button>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '20px', fontWeight: 800, color: '#b91c1c' }}>{latestText}</span>
        <span style={{ fontSize: '13px', color: '#475569' }}>{compareText}</span>
      </div>
      {chart}
      <div style={{ fontSize: '12px', color: '#64748b' }}>{footer}</div>
    </div>
  );
}

const GRID_STYLE: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
  gap: '12px',
};

export function GoalTrackingPanel({ scorecards, onNavigate }: { scorecards: PulseScorecards; onNavigate: (view: string) => void }) {
  const { goalMisses, goalsLoading, goalCount, goalsNote } = scorecards;
  const openGoals = () => onNavigate('goals');

  if (goalsLoading && goalMisses.length === 0) return <EmptyState message="Checking goals…" />;
  if (goalCount === 0) {
    return <EmptyState message="No goals are set for this company yet." actionLabel="Set goals" onAction={openGoals} />;
  }

  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <div style={{ fontSize: '13px', color: '#64748b' }}>
        Goals from Expense Goals and Operational Goals that the latest closed month did not meet. Red bars are months that missed the goal; the dashed line is the goal.
      </div>
      {goalsNote && <div style={{ fontSize: '12px', color: '#9a3412' }}>{goalsNote}</div>}
      {goalMisses.length === 0 ? (
        <EmptyState message={`All ${goalCount} goal${goalCount === 1 ? '' : 's'} were met in the latest closed month.`} />
      ) : (
        <div style={GRID_STYLE}>
          {goalMisses.map((miss) => (
            <ScorecardCard
              key={miss.key}
              title={miss.label}
              subtitle={`${miss.section} · ${miss.goalPage}`}
              latestText={miss.format(miss.latestValue)}
              compareText={`${miss.latestLabel} vs ${miss.direction === 'at-most' ? 'max' : 'min'} goal ${miss.format(miss.goal)}`}
              footer={`Missed ${miss.missedMonths} of the last ${miss.monthsWithData} month${miss.monthsWithData === 1 ? '' : 's'}`}
              chart={<PulseMiniChart kind="bar" points={miss.points} reference={miss.goal} referenceLabel="Goal" format={miss.format} />}
              onOpen={openGoals}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function KpiAlertsPanel({ scorecards, onNavigate }: { scorecards: PulseScorecards; onNavigate: (view: string) => void }) {
  const { kpiAlerts, kpisLoading, hasBenchmarks, hasKpiHistory } = scorecards;
  const openKpis = () => onNavigate('kpis');

  if (kpisLoading) return <EmptyState message="Loading KPIs…" />;
  if (!hasBenchmarks) {
    return <EmptyState message="No industry benchmarks are available for this company's industry and size." />;
  }
  if (!hasKpiHistory) {
    return <EmptyState message="No closed months of financial data are available to compare with benchmarks yet." />;
  }

  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <div style={{ fontSize: '13px', color: '#64748b' }}>
        KPI Dashboard ratios that were worse than the industry benchmark in the latest closed month. Red points are months worse than the benchmark; the dashed line is the benchmark.
      </div>
      {kpiAlerts.length === 0 ? (
        <EmptyState message="Every KPI with an industry benchmark met or beat it in the latest closed month." />
      ) : (
        <div style={GRID_STYLE}>
          {kpiAlerts.map((kpi) => (
            <ScorecardCard
              key={kpi.key}
              title={kpi.label}
              subtitle={kpi.group}
              latestText={kpi.formatValue(kpi.latestValue)}
              compareText={`${kpi.latestLabel} vs industry ${kpi.benchmarkDisplay} (${kpi.worseIf === 'lower' ? 'higher is better' : 'lower is better'})`}
              footer={`Worse than benchmark ${kpi.worseMonths} of the last ${kpi.monthsWithData} month${kpi.monthsWithData === 1 ? '' : 's'}`}
              chart={<PulseMiniChart kind="line" points={kpi.points} reference={kpi.benchmark} referenceLabel="Industry benchmark" format={kpi.formatValue} />}
              onOpen={openKpis}
            />
          ))}
        </div>
      )}
    </div>
  );
}
