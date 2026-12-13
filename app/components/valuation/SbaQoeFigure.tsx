'use client';

import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from 'recharts';
import type { SbaFigure, SbaFigureFormat } from '@/lib/qoe/sba-report';

// Two half-width figures plus the gap fit a landscape page.
const FULL = { width: 960, height: 340 };
const HALF = { width: 480, height: 300 };

function axisFormatter(format: SbaFigureFormat) {
  return (value: number) => {
    if (format === 'percent') return `${Math.round(value)}%`;
    if (format === 'days') return `${Math.round(value)}d`;
    if (format === 'ratio') return `${value.toFixed(1)}x`;
    const abs = Math.abs(value);
    const sign = value < 0 ? '−' : '';
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}K`;
    return `${sign}$${Math.round(abs)}`;
  };
}

/** Fixed-size chart with animation off, so print and the Word export capture the finished drawing. */
export function SbaQoeFigure({ figure }: { figure: SbaFigure }) {
  const size = figure.half ? HALF : FULL;
  const hasRight = figure.series.some((s) => s.axis === 'right');
  const manyPoints = figure.points.length > (figure.half ? 6 : 14);
  return (
    <div data-word-keep="1" style={{ marginBottom: '18px', breakInside: 'avoid' }}>
      <h3 data-word-heading="2" style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 6px' }}>
        {figure.title}
      </h3>
      {/* Inline spans, not flex: the Word export turns a two-item flex row into a label and a right-tabbed value. */}
      <div style={{ fontSize: '12px', color: '#334155', margin: '0 0 4px', maxWidth: `${size.width}px`, lineHeight: 1.6 }}>
        {figure.series
          .filter((s) => !s.hidden)
          .map((s, index) => (
            <span key={s.key} style={{ whiteSpace: 'nowrap' }}>
              {index > 0 && <span style={{ whiteSpace: 'pre' }}>{'    '}</span>}
              <span style={{ color: s.color, fontWeight: 700 }}>{s.type === 'line' ? '—' : '■'}</span> {s.label}
            </span>
          ))}
      </div>
      <ComposedChart width={size.width} height={size.height} data={figure.points} margin={{ top: 8, right: hasRight ? 8 : 16, bottom: manyPoints ? 24 : 8, left: 8 }}>
        <CartesianGrid stroke="#e2e8f0" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fontSize: 11, fill: '#475569' }}
          interval={manyPoints ? Math.ceil(figure.points.length / 12) - 1 : 0}
          angle={manyPoints ? -35 : 0}
          textAnchor={manyPoints ? 'end' : 'middle'}
          height={manyPoints ? 48 : 30}
        />
        <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#475569' }} tickFormatter={axisFormatter(figure.leftFormat)} width={64} />
        {hasRight && (
          <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#475569' }} tickFormatter={axisFormatter(figure.rightFormat ?? figure.leftFormat)} width={56} />
        )}
        {figure.series.map((s) =>
          s.type === 'bar' ? (
            <Bar key={s.key} dataKey={s.key} name={s.label} yAxisId={s.axis} stackId={s.stack} fill={s.color} isAnimationActive={false} maxBarSize={56} />
          ) : (
            <Line key={s.key} dataKey={s.key} name={s.label} yAxisId={s.axis} stroke={s.color} strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
          ),
        )}
      </ComposedChart>
    </div>
  );
}
