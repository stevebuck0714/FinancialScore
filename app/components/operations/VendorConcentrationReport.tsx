'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatMoney } from '@/lib/format/currency';
import {
  formatMonthKey,
  resolveVendorConcentrationRange,
  VENDOR_CONCENTRATION_PRESETS,
  type VendorConcentrationBasis,
  type VendorConcentrationPayload,
  type VendorConcentrationPreset,
} from '@/lib/operations/vendor-concentration';
import OperationalReportPanel from './OperationalReportPanel';

type VendorConcentrationReportProps = {
  companyId: string;
  reportKey: string;
  reportLabel: string;
  mode: 'table' | 'chart';
  currency: string;
  locale: string;
  canReorder: boolean;
  isSaving: boolean;
  onMove: (sourceReportKey: string, targetReportKey: string) => void;
  panelStyle?: CSSProperties;
};

const tableStyle = { width: '100%', borderCollapse: 'collapse' as const, minWidth: 720 };
const headerStyle = { padding: '9px 10px', textAlign: 'left' as const, background: '#f8fafc', color: '#475569', fontSize: 11, textTransform: 'uppercase' as const };
const cellStyle = { padding: '9px 10px', borderTop: '1px solid #e2e8f0', color: '#1e293b', fontSize: 13 };
const rightCellStyle = { ...cellStyle, textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' };
const controlStyle: CSSProperties = { border: '1px solid #cbd5e1', borderRadius: 8, padding: '6px 10px', fontSize: 13, color: '#1e293b', background: '#ffffff' };
const pct = (value: number) => `${value.toFixed(1)}%`;

/** Herfindahl bands follow the U.S. merger guidelines (below 1,500 / 1,500–2,500 / above 2,500). */
function concentrationBand(hhi: number): string {
  if (hhi > 2500) return 'Highly concentrated';
  if (hhi >= 1500) return 'Moderately concentrated';
  return 'Unconcentrated';
}

export default function VendorConcentrationReport({
  companyId,
  reportKey,
  reportLabel,
  mode,
  currency,
  locale,
  canReorder,
  isSaving,
  onMove,
  panelStyle,
}: VendorConcentrationReportProps) {
  const defaultRange = useMemo(() => resolveVendorConcentrationRange('last6'), []);
  const [preset, setPreset] = useState<VendorConcentrationPreset>('last6');
  const [customStart, setCustomStart] = useState(defaultRange.startMonth);
  const [customEnd, setCustomEnd] = useState(defaultRange.endMonth);
  const [basis, setBasis] = useState<VendorConcentrationBasis>('payments');
  const [result, setResult] = useState<{ query: string; payload: VendorConcentrationPayload | null; error: string | null } | null>(null);
  const money = (value: number) => formatMoney(Number(value || 0), { currency, locale, decimals: 0 });
  const query = useMemo(() => {
    const params = new URLSearchParams({ companyId, preset, basis });
    if (preset === 'custom') {
      params.set('startMonth', customStart);
      params.set('endMonth', customEnd);
    }
    return params.toString();
  }, [companyId, preset, basis, customStart, customEnd]);
  const loading = result?.query !== query;
  const payload = result?.payload || null;
  const error = loading ? null : result?.error || null;

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/operational-data/vendor-reports/concentration?${query}`)
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Failed to load vendor concentration');
        return body as VendorConcentrationPayload;
      })
      .then((body) => {
        if (!cancelled) setResult({ query, payload: body, error: null });
      })
      .catch((requestError: unknown) => {
        if (!cancelled) {
          setResult((previous) => ({
            query,
            payload: previous?.payload || null,
            error: requestError instanceof Error ? requestError.message : 'Failed to load vendor concentration',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  const basisLabel = (payload?.basis || basis) === 'purchases' ? 'Purchases' : 'Payments';
  const periodLabel = payload
    ? `${formatMonthKey(payload.startMonth)} – ${formatMonthKey(payload.endMonth)}${payload.endIsMonthToDate ? ' (month to date)' : ''}`
    : '';

  const controls = (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#475569', fontWeight: 600 }}>
        Period
        <select value={preset} onChange={(event) => setPreset(event.target.value as VendorConcentrationPreset)} style={controlStyle}>
          {VENDOR_CONCENTRATION_PRESETS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      {preset === 'custom' ? (
        <>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#475569', fontWeight: 600 }}>
            From
            <input type="month" value={customStart} onChange={(event) => event.target.value && setCustomStart(event.target.value)} style={controlStyle} />
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#475569', fontWeight: 600 }}>
            To
            <input type="month" value={customEnd} onChange={(event) => event.target.value && setCustomEnd(event.target.value)} style={controlStyle} />
          </label>
        </>
      ) : null}
      {payload && payload.availableBases.length > 1 ? (
        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
          {payload.availableBases.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setBasis(option)}
              style={{
                border: '1px solid #cbd5e1',
                borderRadius: '999px',
                padding: '6px 12px',
                background: payload.basis === option ? '#e0e7ff' : '#ffffff',
                color: payload.basis === option ? '#3730a3' : '#334155',
                fontWeight: 700,
                cursor: 'pointer',
                fontSize: '12px',
              }}
            >
              {option === 'purchases' ? 'Purchases' : 'Payments'}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  const heading = (
    <div style={{ marginBottom: 12 }}>
      <h2 style={{ fontSize: 24, fontWeight: 700, color: '#1e293b', margin: '0 0 5px' }}>{reportLabel}</h2>
      <div style={{ color: '#64748b', fontSize: 12 }}>
        {basisLabel}{periodLabel ? ` · ${periodLabel}` : ''}
        {payload?.earliestDataMonth ? ` · data available from ${formatMonthKey(payload.earliestDataMonth)}` : ''}
      </div>
    </div>
  );

  const renderBody = () => {
    if (loading) return <div style={{ color: '#64748b', fontSize: 13 }}>Loading {reportLabel.toLowerCase()}…</div>;
    if (error) return <div style={{ color: '#b91c1c', fontSize: 13 }}>{error}</div>;
    if (!payload || payload.rows.length === 0) {
      return <div style={{ padding: 20, color: '#64748b', fontSize: 13 }}>No vendor {basisLabel.toLowerCase()} in this period.</div>;
    }
    const { summary } = payload;
    const summaryItems = [
      { label: 'Top vendor share', value: pct(summary.topVendorSharePct) },
      { label: 'Top 5 share', value: pct(summary.top5SharePct) },
      { label: 'Top 10 share', value: pct(summary.top10SharePct) },
      { label: 'Active vendors', value: summary.vendorCount.toLocaleString() },
      {
        label: 'Concentration score (HHI)',
        value: Math.round(summary.herfindahlIndex).toLocaleString(),
        detail: concentrationBand(summary.herfindahlIndex),
      },
    ];
    const summaryLine = (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 16 }}>
        {summaryItems.map((item) => (
          <div key={item.label} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 12px' }}>
            <div style={{ fontSize: 11, color: '#64748b', marginBottom: 4 }}>{item.label}</div>
            <div style={{ fontSize: 18, fontWeight: 700, color: '#0f172a' }}>{item.value}</div>
            {item.detail ? <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{item.detail}</div> : null}
          </div>
        ))}
      </div>
    );

    if (mode === 'chart') {
      const chartRows = [
        ...payload.rows.map((row) => ({ vendorName: row.vendorName, sharePct: row.sharePct })),
        ...(payload.otherVendors
          ? [{ vendorName: `All other vendors (${payload.otherVendors.vendorCount})`, sharePct: payload.otherVendors.sharePct }]
          : []),
      ];
      return (
        <>
          {summaryLine}
          <div style={{ width: '100%', height: Math.max(260, chartRows.length * 34 + 40) }}>
            <ResponsiveContainer>
              <BarChart data={chartRows} layout="vertical" margin={{ top: 4, right: 48, bottom: 4, left: 8 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                <XAxis type="number" tickFormatter={(value: number) => `${value}%`} tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis type="category" dataKey="vendorName" width={220} tick={{ fontSize: 12, fill: '#1e293b' }} />
                <Tooltip formatter={(value) => [pct(Number(value)), `Share of ${basisLabel.toLowerCase()}`]} />
                <Bar dataKey="sharePct" fill="#4f46e5" radius={[0, 4, 4, 0]}>
                  <LabelList dataKey="sharePct" position="right" formatter={(value) => pct(Number(value))} style={{ fontSize: 11, fill: '#334155' }} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      );
    }

    const eightyIndex = payload.rows.findIndex((row) => row.cumulativeSharePct >= 80);
    return (
      <>
        {summaryLine}
        <div style={{ overflowX: 'auto' }}>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={headerStyle}>Vendor</th>
                <th style={{ ...headerStyle, textAlign: 'right' }}>{basisLabel}</th>
                <th style={{ ...headerStyle, textAlign: 'right' }}>Share</th>
                <th style={{ ...headerStyle, textAlign: 'right' }}>Running share</th>
              </tr>
            </thead>
            <tbody>
              {payload.rows.map((row, index) => (
                <tr key={row.vendorName}>
                  <td style={cellStyle}><strong>{row.vendorName}</strong></td>
                  <td style={rightCellStyle}>{money(row.amount)}</td>
                  <td style={rightCellStyle}>{pct(row.sharePct)}</td>
                  <td style={{ ...rightCellStyle, fontWeight: index === eightyIndex ? 800 : undefined }}>
                    {pct(row.cumulativeSharePct)}
                    {index === eightyIndex ? <span style={{ color: '#64748b', fontSize: 11, fontWeight: 600 }}> · 80% reached</span> : null}
                  </td>
                </tr>
              ))}
              {payload.otherVendors ? (
                <tr>
                  <td style={{ ...cellStyle, color: '#475569' }}>All other vendors ({payload.otherVendors.vendorCount})</td>
                  <td style={rightCellStyle}>{money(payload.otherVendors.amount)}</td>
                  <td style={rightCellStyle}>{pct(payload.otherVendors.sharePct)}</td>
                  <td style={rightCellStyle}>{pct(100)}</td>
                </tr>
              ) : null}
              <tr>
                <td style={{ ...cellStyle, fontWeight: 800 }}>Total</td>
                <td style={{ ...rightCellStyle, fontWeight: 800 }}>{money(summary.total)}</td>
                <td style={{ ...rightCellStyle, fontWeight: 800 }}>{pct(100)}</td>
                <td style={rightCellStyle} />
              </tr>
            </tbody>
          </table>
        </div>
      </>
    );
  };

  return (
    <OperationalReportPanel
      reportKey={reportKey}
      canReorder={canReorder}
      isSaving={isSaving}
      onMove={onMove}
      style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '24px', ...panelStyle }}
    >
      {heading}
      {controls}
      {renderBody()}
    </OperationalReportPanel>
  );
}
