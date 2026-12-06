'use client';

import React, { useMemo, useState } from 'react';
import type { MonthlyDataRow } from '../types';
import { balanceSheetPosition, buildRatioTrendData, ratioMonthKey, type RatioTrendPoint } from '../utils/ratio-trend-data';
import { calculateEbitda } from '@/lib/financial/ebitda';
import { formatMoney } from '@/lib/format/currency';
import { DEFAULT_BASE_CURRENCY } from '@/lib/constants/currencies';

type MetricFormat = 'currency' | 'percent' | 'ratio' | 'days' | 'months';

type MetricValue = { value: number | null; note?: string };

type Metric = {
  label: string;
  format: MetricFormat;
  better: 'higher' | 'lower';
  valueFor: (monthKey: string) => MetricValue;
};

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const toNumber = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const monthLabel = (key: string, names: string[], shortYear: boolean) => {
  const [mm, yyyy] = key.split('-');
  return `${names[Number(mm) - 1]} ${shortYear ? yyyy.slice(2) : yyyy}`;
};

const shiftKey = (key: string, months: number) => {
  const [mm, yyyy] = key.split('-').map(Number);
  const total = yyyy * 12 + (mm - 1) + months;
  return `${String((total % 12) + 1).padStart(2, '0')}-${Math.floor(total / 12)}`;
};

const ratio = (numerator: number, denominator: number): number | null => (denominator ? numerator / denominator : null);

const HEADER_BLUE = '#1F70C1';

export default function KpiSummaryView({
  monthly,
  companyName,
  displayCurrency,
  locale,
}: {
  monthly: MonthlyDataRow[];
  companyName: string;
  displayCurrency?: string | null;
  locale?: string | null;
}) {
  const currency = displayCurrency || DEFAULT_BASE_CURRENCY;
  const trend = useMemo(() => buildRatioTrendData(monthly), [monthly]);
  const rowsByKey = useMemo(() => {
    const map = new Map<string, MonthlyDataRow>();
    (monthly || []).forEach((row) => {
      const key = ratioMonthKey(row);
      if (key) map.set(key, row);
    });
    return map;
  }, [monthly]);
  const trendByKey = useMemo(() => new Map(trend.map((point) => [point.month, point])), [trend]);
  const monthKeys = useMemo(() => trend.map((point) => point.month), [trend]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const currentKey = selectedKey && monthKeys.includes(selectedKey) ? selectedKey : monthKeys[monthKeys.length - 1];

  const metrics = useMemo(() => {
    const row = (key: string) => rowsByKey.get(key) || null;
    const point = (key: string): RatioTrendPoint | null => trendByKey.get(key) || null;
    const income = (key: string) => {
      const m = row(key) as any;
      if (!m) return null;
      const revenue = toNumber(m.revenue);
      const cogs = toNumber(m.cogsTotal);
      const netProfit = toNumber(m.netProfit) || revenue - cogs - toNumber(m.expense);
      const ebitda = calculateEbitda(m);
      return { revenue, grossProfit: revenue - cogs, netProfit, ebitda, ebit: ebitda - toNumber(m.depreciationAmortization) };
    };
    const balance = (key: string) => {
      const m = row(key);
      return m ? balanceSheetPosition(m) : null;
    };
    const netCashFlow = (key: string): number | null => {
      const current = balance(key);
      const prior = balance(shiftKey(key, -1));
      return current && prior ? current.cash - prior.cash : null;
    };
    const amount = (pick: (values: NonNullable<ReturnType<typeof income>>) => number) => (key: string): MetricValue => {
      const values = income(key);
      return { value: values ? pick(values) : null };
    };
    const margin = (pick: (values: NonNullable<ReturnType<typeof income>>) => number) => (key: string): MetricValue => {
      const values = income(key);
      return { value: values ? ratio(pick(values), values.revenue) : null };
    };
    const fromTrend = (field: keyof RatioTrendPoint) => (key: string): MetricValue => {
      const value = point(key)?.[field];
      return { value: typeof value === 'number' && Number.isFinite(value) ? value : null };
    };
    const fromBalance = (pick: (values: NonNullable<ReturnType<typeof balance>>) => number | null) => (key: string): MetricValue => {
      const values = balance(key);
      return { value: values ? pick(values) : null };
    };

    const sections: Array<{ title: string; metrics: Metric[] }> = [
      {
        title: 'Profitability',
        metrics: [
          { label: 'Total Income', format: 'currency', better: 'higher', valueFor: amount((v) => v.revenue) },
          { label: 'Net Profit', format: 'currency', better: 'higher', valueFor: amount((v) => v.netProfit) },
          { label: 'Net Profit Margin', format: 'percent', better: 'higher', valueFor: margin((v) => v.netProfit) },
          { label: 'Gross Profit', format: 'currency', better: 'higher', valueFor: amount((v) => v.grossProfit) },
          { label: 'Gross Profit Margin', format: 'percent', better: 'higher', valueFor: margin((v) => v.grossProfit) },
          { label: 'EBITDA', format: 'currency', better: 'higher', valueFor: amount((v) => v.ebitda) },
          { label: 'EBITDA Margin', format: 'percent', better: 'higher', valueFor: margin((v) => v.ebitda) },
          { label: 'EBIT', format: 'currency', better: 'higher', valueFor: amount((v) => v.ebit) },
          { label: 'EBIT Margin', format: 'percent', better: 'higher', valueFor: margin((v) => v.ebit) },
          { label: 'Expense to Income Ratio', format: 'percent', better: 'lower', valueFor: margin((v) => v.revenue - v.netProfit) },
        ],
      },
      {
        title: 'Liquidity',
        metrics: [
          { label: 'Bank Accounts', format: 'currency', better: 'higher', valueFor: fromBalance((v) => v.cash) },
          { label: 'Net Cash Flow', format: 'currency', better: 'higher', valueFor: (key) => ({ value: netCashFlow(key) }) },
          { label: 'Working Capital', format: 'currency', better: 'higher', valueFor: fromTrend('workingCapital') },
          { label: 'Current Ratio', format: 'ratio', better: 'higher', valueFor: fromTrend('currentRatio') },
          { label: 'Cash Ratio', format: 'ratio', better: 'higher', valueFor: fromBalance((v) => (v.tcl > 0 ? v.cash / v.tcl : null)) },
          {
            label: 'Cash Runway (Months)',
            format: 'months',
            better: 'higher',
            valueFor: (key) => {
              const flow = netCashFlow(key);
              const cash = balance(key)?.cash;
              if (flow === null || cash === undefined) return { value: null };
              if (flow >= 0) return { value: null, note: 'Cash positive' };
              return { value: cash > 0 ? cash / -flow : 0 };
            },
          },
          {
            label: 'Cash Flow Margin',
            format: 'percent',
            better: 'higher',
            valueFor: (key) => {
              const flow = netCashFlow(key);
              const values = income(key);
              return { value: flow === null || !values ? null : ratio(flow, values.revenue) };
            },
          },
        ],
      },
      {
        title: 'Efficiency',
        metrics: [
          { label: 'Debt to Equity', format: 'percent', better: 'lower', valueFor: fromTrend('debtToNW') },
          { label: 'Debt to Assets', format: 'percent', better: 'lower', valueFor: fromBalance((v) => ratio(v.totalLiabilities, v.totalAssets)) },
          { label: 'Equity to Assets', format: 'percent', better: 'higher', valueFor: fromBalance((v) => ratio(v.equity, v.totalAssets)) },
          { label: 'Return on Equity (LTM)', format: 'percent', better: 'higher', valueFor: fromTrend('roe') },
          { label: 'Return on Assets (LTM)', format: 'percent', better: 'higher', valueFor: fromTrend('roa') },
          { label: 'AR Days', format: 'days', better: 'lower', valueFor: fromTrend('daysAR') },
          { label: 'AP Days', format: 'days', better: 'lower', valueFor: fromTrend('daysAP') },
        ],
      },
    ];
    return sections;
  }, [rowsByKey, trendByKey]);

  if (!currentKey) {
    return (
      <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px', textAlign: 'center' }}>
        <div style={{ fontSize: '18px', color: '#ef4444' }}>No closed months of financial data are available yet.</div>
      </div>
    );
  }

  const priorMonthKey = shiftKey(currentKey, -1);
  const priorYearKey = shiftKey(currentKey, -12);

  const formatValue = (format: MetricFormat, { value, note }: MetricValue): string => {
    if (note) return note;
    if (value === null) return '—';
    if (format === 'currency') return formatMoney(value, { currency, locale });
    if (format === 'percent') return `${(value * 100).toFixed(1)}%`;
    if (format === 'days') return value.toFixed(0);
    if (format === 'months') return value.toFixed(1);
    return value.toFixed(2);
  };

  const renderTrend = (metric: { format: MetricFormat; better: 'higher' | 'lower' }, current: MetricValue, base: MetricValue) => {
    if (current.value === null || base.value === null) {
      return <span style={{ color: '#94a3b8' }}>{current.note || base.note ? 'n/m' : '—'}</span>;
    }
    let change: number;
    let text: string;
    if (metric.format === 'percent') {
      change = (current.value - base.value) * 100;
      text = `${change > 0 ? '+' : ''}${change.toFixed(1)} pts`;
    } else {
      if (base.value <= 0) return <span style={{ color: '#94a3b8' }}>n/m</span>;
      change = ((current.value - base.value) / base.value) * 100;
      text = `${change > 0 ? '+' : ''}${change.toFixed(1)}%`;
    }
    if (Math.abs(change) < 0.05) return <span style={{ color: '#64748b' }}>{text.replace('-', '')}</span>;
    const favorable = metric.better === 'higher' ? change > 0 : change < 0;
    const color = favorable ? '#16a34a' : '#dc2626';
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', justifyContent: 'flex-end' }}>
        <span style={{ color, fontSize: '11px' }}>{change > 0 ? '▲' : '▼'}</span>
        <span style={{ color: '#1e293b' }}>{text}</span>
      </span>
    );
  };

  const headerCell: React.CSSProperties = { background: HEADER_BLUE, color: '#fff', fontSize: '12px', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', padding: '8px 10px', textAlign: 'right' };
  const cell: React.CSSProperties = { padding: '7px 10px', fontSize: '13px', color: '#1e293b', textAlign: 'right', borderBottom: '1px solid #f1f5f9', whiteSpace: 'nowrap' };
  const gap: React.CSSProperties = { width: '20px', padding: 0, background: 'transparent', border: 'none' };

  return (
    <div className="kpi-summary-container" style={{ maxWidth: '1400px', margin: '0 auto', padding: '32px' }}>
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          .kpi-summary-container, .kpi-summary-container * { visibility: visible !important; }
          .kpi-summary-container { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; max-width: none !important; padding: 0 !important; }
          .kpi-summary-container .no-print { display: none !important; }
          .kpi-summary-container .print-only { display: inline !important; }
          .kpi-summary-container * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '16px', flexWrap: 'wrap', borderBottom: `2px solid ${HEADER_BLUE}`, paddingBottom: '8px', marginBottom: '20px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '28px', fontWeight: 400, color: '#334155' }}>
            <span style={{ color: HEADER_BLUE, fontWeight: 700 }}>KPI</span> Summary
          </h1>
          <div style={{ fontSize: '13px', color: '#64748b', marginTop: '2px' }}>{companyName}</div>
        </div>
        <div>
          <select
            className="no-print"
            value={currentKey}
            onChange={(event) => setSelectedKey(event.target.value)}
            style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', color: HEADER_BLUE, fontWeight: 600, background: '#fff', cursor: 'pointer' }}
          >
            {[...monthKeys].reverse().map((key) => <option key={key} value={key}>{monthLabel(key, MONTH_FULL, false)}</option>)}
          </select>
          <span className="print-only" style={{ display: 'none', fontSize: '13px', color: HEADER_BLUE, fontWeight: 600 }}>{monthLabel(currentKey, MONTH_FULL, false)}</span>
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <colgroup>
          <col style={{ width: '28%' }} />
          <col style={{ width: '13%' }} />
          <col style={{ width: '20px' }} />
          <col style={{ width: '14%' }} />
          <col style={{ width: '13%' }} />
          <col style={{ width: '20px' }} />
          <col style={{ width: '14%' }} />
          <col style={{ width: '13%' }} />
        </colgroup>
        <tbody>
          <tr>
            <td />
            <td style={{ ...cell, borderBottom: 'none', color: '#64748b', fontSize: '12px', textAlign: 'center' }}>{monthLabel(currentKey, MONTH_ABBR, true)}</td>
            <td style={gap} />
            <td colSpan={2} style={{ ...cell, borderBottom: 'none', color: '#64748b', fontSize: '12px', textAlign: 'left', paddingLeft: '20px' }}>{monthLabel(priorMonthKey, MONTH_ABBR, true)}</td>
            <td style={gap} />
            <td colSpan={2} style={{ ...cell, borderBottom: 'none', color: '#64748b', fontSize: '12px', textAlign: 'left', paddingLeft: '20px' }}>{monthLabel(priorYearKey, MONTH_ABBR, true)}</td>
          </tr>
          {metrics.map((section) => (
            <React.Fragment key={section.title}>
              <tr style={{ breakInside: 'avoid' }}>
                <td style={{ ...headerCell, textAlign: 'left' }}>{section.title}</td>
                <td style={headerCell}>Actuals</td>
                <td style={gap} />
                <td style={headerCell}>Prior Month</td>
                <td style={headerCell}>Trend</td>
                <td style={gap} />
                <td style={headerCell}>Prior Year</td>
                <td style={headerCell}>Trend</td>
              </tr>
              {section.metrics.map((metric) => {
                const current = metric.valueFor(currentKey);
                const priorMonth = metric.valueFor(priorMonthKey);
                const priorYear = metric.valueFor(priorYearKey);
                return (
                  <tr key={metric.label}>
                    <td style={{ ...cell, textAlign: 'left' }}>{metric.label}</td>
                    <td style={cell}>{formatValue(metric.format, current)}</td>
                    <td style={gap} />
                    <td style={cell}>{formatValue(metric.format, priorMonth)}</td>
                    <td style={cell}>{renderTrend(metric, current, priorMonth)}</td>
                    <td style={gap} />
                    <td style={cell}>{formatValue(metric.format, priorYear)}</td>
                    <td style={cell}>{renderTrend(metric, current, priorYear)}</td>
                  </tr>
                );
              })}
              <tr><td colSpan={8} style={{ height: '24px', border: 'none' }} /></tr>
            </React.Fragment>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: '11px', color: '#64748b' }}>
        Percentage metrics show the change in percentage points. n/m means the change is not meaningful because the starting value is zero or negative. Return on equity, return on assets, and AR and AP days use the trailing twelve months, matching the Ratios tab.
      </div>
    </div>
  );
}
