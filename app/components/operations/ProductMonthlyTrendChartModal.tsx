'use client';

import React from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  FORECAST_MONTH_LABELS,
  FORECAST_MONTHS,
  type ForecastMonth,
} from '@/lib/operations/product-revenue-forecast';
import { estMonthIndex, estYear } from '@/lib/time/eastern';

export type ProductMonthlyTrendPoint = {
  month: string;
  forecast: number | null;
  forecastAdj: number;
  actual: number | null;
};

function lastCompletedCalendarMonth(year: number): number {
  const currentYear = estYear();
  if (year < currentYear) return 12;
  if (year > currentYear) return 0;
  return estMonthIndex();
}

type ProductMonthlyTrendChartModalProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  unit: 'qty' | 'money';
  rows: ProductMonthlyTrendPoint[];
  loading?: boolean;
  error?: string | null;
  showAdjusted?: boolean;
  showValuesTable?: boolean;
};

export function buildProductMonthlyTrendRows(
  months: Record<number, { forecast?: number; adjusted?: number; actual?: number }>,
  year: number
): ProductMonthlyTrendPoint[] {
  const lastActualMonth = lastCompletedCalendarMonth(year);
  return FORECAST_MONTHS.map((month: ForecastMonth) => {
    const bucket = months[month] || {};
    return {
      month: FORECAST_MONTH_LABELS[month],
      forecast: Number(bucket.forecast || 0),
      forecastAdj: Number(bucket.adjusted || 0),
      actual: month <= lastActualMonth ? Number(bucket.actual || 0) : null,
    };
  });
}

function formatValue(value: number | null | undefined, unit: 'qty' | 'money'): string {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value || 0);
  if (unit === 'money') {
    return Math.round(numeric).toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    });
  }
  return numeric.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

export default function ProductMonthlyTrendChartModal({
  open,
  onClose,
  title,
  subtitle,
  unit,
  rows,
  loading,
  error,
  showAdjusted = true,
  showValuesTable = false,
}: ProductMonthlyTrendChartModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.45)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          width: 'min(920px, 96vw / var(--app-scale, 1))',
          background: '#ffffff',
          borderRadius: 14,
          border: '1px solid #e2e8f0',
          boxShadow: '0 24px 80px rgba(15, 23, 42, 0.28)',
          padding: 18,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#0f172a' }}>{title}</h3>
            {subtitle ? (
              <div style={{ marginTop: 4, fontSize: 12, color: '#64748b' }}>{subtitle}</div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              border: '1px solid #cbd5e1',
              background: '#ffffff',
              borderRadius: 8,
              padding: '6px 10px',
              fontSize: 12,
              fontWeight: 700,
              color: '#334155',
              cursor: 'pointer',
            }}
          >
            Close
          </button>
        </div>
        {loading ? (
          <div style={{ padding: '28px 0', color: '#64748b', fontSize: 13 }}>Loading monthly trend…</div>
        ) : error ? (
          <div style={{ padding: '28px 0', color: '#b91c1c', fontSize: 13 }}>{error}</div>
        ) : (
          <>
            <ResponsiveContainer width="100%" height={360}>
              <LineChart data={rows} margin={{ top: 12, right: 20, left: 8, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="month" stroke="#64748b" style={{ fontSize: 12 }} />
                <YAxis
                  stroke="#64748b"
                  style={{ fontSize: 12 }}
                  tickFormatter={(value) => formatValue(Number(value || 0), unit)}
                />
                <Tooltip
                  formatter={(value: any, name: any) => {
                    if (value == null || !Number.isFinite(Number(value))) return null;
                    return [formatValue(Number(value), unit), String(name)];
                  }}
                  contentStyle={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 8 }}
                />
                <Legend />
                <Line type="monotone" dataKey="forecast" name="Forecast" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} />
                {showAdjusted ? (
                  <Line type="monotone" dataKey="forecastAdj" name="Forecast - ADJ" stroke="#7c3aed" strokeWidth={2.5} dot={{ r: 3 }} />
                ) : null}
                <Line type="monotone" dataKey="actual" name="Actual" stroke="#16a34a" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} />
              </LineChart>
            </ResponsiveContainer>
            {showValuesTable ? (
              <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', position: 'sticky', top: 0 }}>
                      <th style={{ padding: '7px 10px', textAlign: 'left', color: '#334155' }}>Month</th>
                      <th style={{ padding: '7px 10px', textAlign: 'right', color: '#334155' }}>Forecast</th>
                      <th style={{ padding: '7px 10px', textAlign: 'right', color: '#334155' }}>Actual</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.month} style={{ borderTop: '1px solid #e2e8f0' }}>
                        <td style={{ padding: '6px 10px' }}>{row.month}</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right' }}>{formatValue(row.forecast, unit)}</td>
                        <td style={{ padding: '6px 10px', textAlign: 'right' }}>{formatValue(row.actual, unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
