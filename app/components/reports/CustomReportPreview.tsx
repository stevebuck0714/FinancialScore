'use client';

import React from 'react';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatMoney, formatMoneyCompact } from '@/lib/format/currency';

const seriesColors = ['#1F70C1', '#16a34a', '#f97316', '#7c3aed', '#dc2626', '#0891b2'];

const COMPACT_TABLE_ROWS = 5;

export function formatValue(value: number, format?: string, currency: string = 'USD', locale?: string) {
  if (format === 'percent') return `${(value * 100).toFixed(1)}%`;
  if (format === 'unitCurrency') {
    return formatMoney(Number(value || 0), { currency, locale, decimals: 2 });
  }
  if (format === 'currency') {
    return formatMoneyCompact(Number(value || 0), { currency, locale });
  }
  return Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

export function formatDate(value?: string) {
  if (!value) return 'Not available';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${month}/${day}/${year}`;
}

function getSeriesValue(row: any, field: string) {
  return Number(row?.values?.[field] ?? 0);
}

function buildChartRows(rows: any[], series: any[]) {
  return rows.map((row) => {
    const chartRow: Record<string, any> = {
      month: row.month,
      monthDate: row.monthDate,
    };
    series.forEach((item: any) => {
      chartRow[item.field] = getSeriesValue(row, item.field);
    });
    return chartRow;
  });
}

function formatTooltipValue(
  value: unknown,
  name: unknown,
  props: any,
  series: any[],
  currency: string = 'USD',
  locale?: string
) {
  const field = props?.dataKey ? String(props.dataKey) : '';
  const meta = series.find((item: any) => item.field === field);
  return [formatValue(Number(value || 0), meta?.format, currency, locale), meta?.label || String(name || field)];
}

/** Renders a Custom Reports / Corelytics Insights preview payload. `compact` is the Library card thumbnail. */
export default function CustomReportPreview({
  config,
  rows,
  tableRows = [],
  tableColumns = [],
  currency = 'USD',
  locale,
  compact = false,
  emptyMessage,
}: {
  config: any;
  rows: any[];
  tableRows?: any[];
  tableColumns?: any[];
  currency?: string;
  locale?: string;
  compact?: boolean;
  emptyMessage?: string;
}) {
  const fmt = (value: number, format?: string) => formatValue(value, format, currency, locale);
  const series = Array.isArray(config?.series) ? config.series : [];
  const chartType = String(config?.chartType || 'line');
  const hasRows = (chartType === 'table' && tableRows.length > 0) || (rows.length > 0 && series.length > 0);
  const isDimensionRows = rows.length > 0 && rows.some((row) => row?.name || row?.dimension);
  const primarySeries = series[0];
  const dimensionChartRows = isDimensionRows
    ? rows.map((row, index) => ({
        name: String(row?.name || row?.dimension || `Item ${index + 1}`),
        value: Number(row?.value ?? row?.values?.[primarySeries?.field] ?? 0),
        ...Object.fromEntries(series.map((item: any) => [item.field, Number(row?.values?.[item.field] ?? 0)])),
      }))
    : [];
  const frameStyle: React.CSSProperties = compact
    ? { height: '100%', background: '#fff' }
    : { marginTop: '18px', height: '380px', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', background: '#fff' };
  const tableFrameStyle: React.CSSProperties = compact
    ? { height: '100%', overflow: 'hidden' }
    : { marginTop: '18px', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '12px' };
  const cellPadding = compact ? '5px 6px' : '9px 10px';
  const headPadding = compact ? '6px' : '10px';
  const tableFontSize = compact ? '11px' : '12px';

  if (!hasRows) {
    return (
      <div style={compact
        ? { height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '12px' }
        : { marginTop: '18px', padding: '18px', border: '1px dashed #cbd5e1', borderRadius: '12px', color: '#64748b', fontSize: '13px' }}
      >
        {emptyMessage || 'No preview data is available for this report yet.'}
      </div>
    );
  }

  if (chartType === 'table') {
    if (tableRows.length > 0 && tableColumns.length > 0) {
      const visibleRows = compact ? tableRows.slice(0, COMPACT_TABLE_ROWS) : tableRows;
      return (
        <div style={tableFrameStyle}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: tableFontSize }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                {tableColumns.map((column: any) => (
                  <th key={column.key} style={{ textAlign: column.type === 'metric' ? 'right' : 'left', padding: headPadding, borderBottom: '1px solid #e2e8f0', whiteSpace: compact ? 'nowrap' : undefined }}>
                    {column.label || column.key}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row: any, rowIndex: number) => (
                <tr key={`${row.jobId || row.jobName || row.date || 'row'}-${rowIndex}`}>
                  {tableColumns.map((column: any) => {
                    const rawValue = column.type === 'metric' ? row?.values?.[column.key] : row?.[column.key];
                    const value = column.type === 'metric'
                      ? fmt(Number(rawValue || 0), column.format)
                      : column.type === 'date'
                        ? formatDate(String(rawValue || ''))
                        : String(rawValue || '');
                    return (
                      <td key={column.key} style={{ padding: cellPadding, borderBottom: '1px solid #f1f5f9', textAlign: column.type === 'metric' ? 'right' : 'left', color: '#334155', fontWeight: column.key === 'jobName' ? 700 : 400, whiteSpace: compact ? 'nowrap' : undefined }}>
                        {value || '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    const visibleRows = compact ? rows.slice(-COMPACT_TABLE_ROWS) : rows;
    return (
      <div style={tableFrameStyle}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: tableFontSize }}>
          <thead>
            <tr style={{ background: '#f8fafc' }}>
              <th style={{ textAlign: 'left', padding: headPadding, borderBottom: '1px solid #e2e8f0' }}>Month</th>
              {series.map((item: any) => (
                <th key={item.field} style={{ textAlign: 'right', padding: headPadding, borderBottom: '1px solid #e2e8f0' }}>{item.label || item.field}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={row.monthDate}>
                <td style={{ padding: cellPadding, borderBottom: '1px solid #f1f5f9', color: '#334155', fontWeight: 700 }}>{row.month}</td>
                {series.map((item: any) => (
                  <td key={item.field} style={{ padding: cellPadding, borderBottom: '1px solid #f1f5f9', textAlign: 'right', color: '#334155' }}>
                    {fmt(getSeriesValue(row, item.field), item.format)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (chartType === 'pie') {
    const values = isDimensionRows
      ? dimensionChartRows.map((row, index) => ({
          field: row.name,
          name: row.name,
          value: Math.max(0, row.value),
          color: seriesColors[index % seriesColors.length],
          format: primarySeries?.format,
        }))
      : (() => {
          const latest = rows[rows.length - 1];
          return series.map((item: any, index: number) => ({
            ...item,
            name: item.label || item.field,
            value: Math.max(0, getSeriesValue(latest, item.field)),
            color: seriesColors[index % seriesColors.length],
          }));
        })();

    return (
      <div style={compact ? frameStyle : { marginTop: '18px', height: '340px', padding: '12px', border: '1px solid #e2e8f0', borderRadius: '12px', background: '#fff' }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip formatter={(value: any, name: any, props: any) => (
              isDimensionRows
                ? [fmt(Number(value || 0), primarySeries?.format), String(name)]
                : formatTooltipValue(value, name, props, values)
            )} />
            {!compact && (
              <Legend
                layout="vertical"
                align="right"
                verticalAlign="middle"
                wrapperStyle={{ maxWidth: '40%', maxHeight: '100%', overflowY: 'auto', paddingLeft: '16px', lineHeight: '22px' }}
              />
            )}
            <Pie
              data={values}
              dataKey="value"
              nameKey="name"
              outerRadius={compact ? '85%' : 110}
              label={compact ? false : (entry: any) => fmt(Number(entry.value || 0), entry.format || primarySeries?.format)}
              isAnimationActive={!compact}
            >
              {values.map((item: any) => (
                <Cell key={item.field} fill={item.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
    );
  }

  if (isDimensionRows && (chartType === 'bar' || chartType === 'grouped_bar')) {
    return (
      <div style={frameStyle}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={dimensionChartRows} margin={compact ? { top: 6, right: 6, bottom: 6, left: 6 } : { top: 16, right: 24, bottom: 72, left: 22 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="name" hide={compact} tick={{ fontSize: 11, fill: '#64748b' }} angle={-35} textAnchor="end" interval={0} height={84} />
            <YAxis hide={compact} tick={{ fontSize: 12, fill: '#64748b' }} tickFormatter={(value) => fmt(Number(value || 0), primarySeries?.format)} />
            <Tooltip formatter={(value: any, name: any, props: any) => formatTooltipValue(value, name, props, series, currency, locale)} />
            {chartType === 'grouped_bar' && series.length > 1
              ? series.map((item: any, index: number) => (
                  <Bar key={item.field} dataKey={item.field} name={item.label || item.field} fill={seriesColors[index % seriesColors.length]} radius={[4, 4, 0, 0]} isAnimationActive={!compact} />
                ))
              : <Bar dataKey="value" name={primarySeries?.label || primarySeries?.field || 'Value'} fill={seriesColors[0]} radius={[4, 4, 0, 0]} isAnimationActive={!compact} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    );
  }

  const chartRows = buildChartRows(rows, series);
  const rightSeries = series.filter((item: any) => item.axis === 'right');
  const barSeries = series.filter((item: any) => chartType === 'bar' || chartType === 'grouped_bar' || chartType === 'stacked_bar' || item.chartType === 'bar');
  const lineSeries = series.filter((item: any) => chartType === 'line' || chartType === 'multi_line' || item.chartType === 'line');
  const leftAxisFormat = (series.find((item: any) => item.axis !== 'right') || series[0])?.format;
  const rightAxisFormat = rightSeries[0]?.format;

  return (
    <div style={frameStyle}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={chartRows}
          margin={compact ? { top: 6, right: 6, bottom: 6, left: 6 } : { top: 16, right: rightSeries.length ? 54 : 24, bottom: 64, left: 22 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
          <XAxis
            dataKey="month"
            hide={compact}
            tick={{ fontSize: 11, fill: '#64748b' }}
            interval={0}
            angle={-45}
            textAnchor="end"
            height={64}
            tickMargin={10}
          />
          <YAxis
            yAxisId="left"
            hide={compact}
            tick={{ fontSize: 12, fill: '#64748b' }}
            tickFormatter={(value) => fmt(Number(value || 0), leftAxisFormat)}
          />
          {rightSeries.length > 0 && (
            <YAxis
              yAxisId="right"
              orientation="right"
              hide={compact}
              tick={{ fontSize: 12, fill: '#64748b' }}
              tickFormatter={(value) => fmt(Number(value || 0), rightAxisFormat)}
            />
          )}
          <Tooltip
            formatter={(value: any, name: any, props: any) => formatTooltipValue(value, name, props, series, currency, locale)}
            labelFormatter={(label) => String(label || '')}
            labelStyle={{ color: '#0f172a', fontWeight: 700 }}
          />
          {!compact && <Legend />}
          {barSeries.map((item: any, index: number) => (
            <Bar
              key={item.field}
              dataKey={item.field}
              name={item.label || item.field}
              yAxisId={item.axis === 'right' ? 'right' : 'left'}
              fill={seriesColors[index % seriesColors.length]}
              stackId={chartType === 'stacked_bar' ? (item.stackGroup || 'stack') : undefined}
              radius={[4, 4, 0, 0]}
              isAnimationActive={!compact}
            />
          ))}
          {lineSeries.map((item: any, index: number) => (
            <Line
              key={item.field}
              type="linear"
              dataKey={item.field}
              name={item.label || item.field}
              yAxisId={item.axis === 'right' ? 'right' : 'left'}
              stroke={seriesColors[(barSeries.length + index) % seriesColors.length]}
              strokeWidth={compact ? 2 : 3}
              dot={compact ? false : { r: 3 }}
              activeDot={{ r: compact ? 4 : 6 }}
              isAnimationActive={!compact}
            />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
