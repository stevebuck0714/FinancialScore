'use client';

import React from 'react';
import type { ScorecardPoint } from './scorecards';

const WIDTH = 300;
const HEIGHT = 96;
const PAD_X = 6;
const PAD_TOP = 10;
const PAD_BOTTOM = 16;

const FLAG_COLOR = '#dc2626';
const OK_COLOR = '#94a3b8';
const LINE_COLOR = '#1f70c1';
const REFERENCE_COLOR = '#0f172a';

export default function PulseMiniChart({
  points,
  reference,
  referenceLabel,
  kind,
  format,
}: {
  points: ScorecardPoint[];
  reference: number;
  referenceLabel: string;
  kind: 'bar' | 'line';
  format: (value: number) => string;
}) {
  const values = points.map((p) => p.value).filter((v): v is number => v != null);
  const domainMax = Math.max(reference, ...values, 0);
  const domainMin = kind === 'bar' ? Math.min(0, ...values) : Math.min(reference, ...values);
  const span = domainMax - domainMin || Math.abs(domainMax) || 1;
  const top = domainMax + span * 0.08;
  const bottom = kind === 'bar' ? domainMin : domainMin - span * 0.08;
  const plotHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const y = (value: number) => PAD_TOP + ((top - value) / (top - bottom || 1)) * plotHeight;
  const slot = (WIDTH - PAD_X * 2) / Math.max(points.length, 1);
  const xCenter = (i: number) => PAD_X + slot * i + slot / 2;
  const referenceY = y(reference);

  const linePath = points
    .map((p, i) => (p.value == null ? null : `${xCenter(i).toFixed(1)},${y(p.value).toFixed(1)}`))
    .filter(Boolean)
    .join(' ');

  return (
    <svg
      width="100%"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${referenceLabel} ${format(reference)}`}
      style={{ display: 'block' }}
    >
      {kind === 'bar' &&
        points.map((p, i) => {
          if (p.value == null) return null;
          const barWidth = Math.min(28, slot * 0.6);
          const yTop = y(Math.max(p.value, 0));
          const yBase = y(Math.min(p.value, 0));
          return (
            <rect
              key={i}
              x={xCenter(i) - barWidth / 2}
              y={yTop}
              width={barWidth}
              height={Math.max(1, yBase - yTop)}
              rx={2}
              fill={p.flagged ? FLAG_COLOR : OK_COLOR}
            >
              <title>{`${p.label}: ${format(p.value)}`}</title>
            </rect>
          );
        })}

      {kind === 'line' && (
        <>
          <polyline points={linePath} fill="none" stroke={LINE_COLOR} strokeWidth={2} />
          {points.map((p, i) =>
            p.value == null ? null : (
              <circle key={i} cx={xCenter(i)} cy={y(p.value)} r={3} fill={p.flagged ? FLAG_COLOR : LINE_COLOR}>
                <title>{`${p.label}: ${format(p.value)}`}</title>
              </circle>
            )
          )}
        </>
      )}

      <line
        x1={PAD_X}
        x2={WIDTH - PAD_X}
        y1={referenceY}
        y2={referenceY}
        stroke={REFERENCE_COLOR}
        strokeWidth={1.25}
        strokeDasharray="4 3"
      />

      {points.map((p, i) => {
        const showLabel = points.length <= 6 || i === 0 || i === points.length - 1 || i % 3 === 0;
        if (!showLabel) return null;
        return (
          <text key={i} x={xCenter(i)} y={HEIGHT - 3} textAnchor="middle" fontSize={9} fill="#64748b">
            {p.label}
          </text>
        );
      })}
    </svg>
  );
}
