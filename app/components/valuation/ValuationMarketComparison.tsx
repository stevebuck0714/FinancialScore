'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_MARKET_APPROACH,
  computeMarketApproach,
  normalizeMarketApproach,
  type MarketApproach,
} from '@/lib/business-valuation/market-approach';
import {
  ComparableSalesCard,
  MarketSourceFields,
  MarketWarnings,
  MultiplesCard,
  marketFormFields,
  marketRight,
} from '../business-valuation/MarketApproachSections';
import { CARD, button, cardSubtitle, cardTitle, money, pendingNote, td } from '../business-valuation/styles';

/**
 * Valuation > Market Comparison. Comparable sales applied to the Quality of Earnings from the QoE Adjustments
 * container (for both SDE and EBITDA) and to trailing twelve-month revenue. Sale prices are taken as including
 * inventory, so the weighted value is the indicated value.
 */
export default function ValuationMarketComparison({
  companyId,
  qualityOfEarnings,
  revenue,
}: {
  companyId: string | null;
  qualityOfEarnings: number;
  revenue: number;
}) {
  const [saved, setSaved] = useState<MarketApproach>({ ...DEFAULT_MARKET_APPROACH, priceExcludesInventory: false });
  const [pending, setPending] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(Boolean(companyId));
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  const hasPending = Object.keys(pending).length > 0;

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    fetch(`/api/valuation-market-comparison?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json?.error || `Failed to load market comparison (${response.status})`);
        if (!cancelled) setSaved({ ...normalizeMarketApproach(json.marketComparison), priceExcludesInventory: false });
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const value = (field: keyof MarketApproach) => (field in pending ? pending[field] : saved[field]);
  const edit = (field: keyof MarketApproach, next: unknown) => {
    setJustSaved(false);
    setPending((current) => ({ ...current, [field]: next }));
  };
  const { comparables, setComparables, selections, editSelection } = marketFormFields(value, edit);

  const preview = useMemo(() => ({ ...normalizeMarketApproach({ ...saved, ...pending }), priceExcludesInventory: false }), [saved, pending]);
  const result = useMemo(
    () =>
      computeMarketApproach(
        preview,
        { sde: qualityOfEarnings, normalizedEbitda: qualityOfEarnings, workingCapital: { revenue } },
        null,
        { transactionStructure: null, valuationDate: null, checkSaleStructure: false },
      ),
    [preview, qualityOfEarnings, revenue],
  );

  const save = async () => {
    if (!companyId || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch('/api/valuation-market-comparison', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, marketComparison: preview }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json?.error || `Failed to save market comparison (${response.status})`);
      setSaved({ ...normalizeMarketApproach(json.marketComparison), priceExcludesInventory: false });
      setPending({});
      setJustSaved(true);
      setImportNote(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (!companyId) return <div style={CARD}>Select a company to compare it with sales of similar businesses.</div>;
  if (loading) return <div style={CARD}>Loading market comparison…</div>;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' }}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
            <div style={cardTitle}>Market comparison</div>
            <div style={cardSubtitle}>Completed sales of comparable private businesses. Import a CSV export from the data provider or enter sales by hand.</div>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
            {hasPending && <span style={pendingNote}>Unsaved changes</span>}
            <button
              type="button"
              disabled={!hasPending || saving}
              onClick={() => void save()}
              style={{ ...button, background: !hasPending && justSaved ? '#16a34a' : button.background, opacity: !hasPending && !justSaved ? 0.55 : 1 }}
            >
              {saving ? 'Saving…' : !hasPending && justSaved ? 'Saved' : 'Save'}
            </button>
          </div>
        </div>
        {error && <div style={{ fontSize: '14px', color: '#b91c1c', marginBottom: '8px' }}>{error}</div>}
        <MarketSourceFields value={value} edit={edit} locked={false} />
        <div style={{ ...cardSubtitle, fontSize: '14px', marginTop: '8px' }}>
          Company figures: SDE and EBITDA use the Quality of Earnings from the QoE Adjustments container ({money(qualityOfEarnings)}); revenue is the last twelve months ({money(revenue)}).
        </div>
      </div>

      <ComparableSalesCard
        comparables={comparables}
        setComparables={setComparables}
        preview={preview}
        result={result}
        locked={false}
        importNote={importNote}
        setImportNote={setImportNote}
        inventoryDefault={{ label: 'Yes (default)', title: "Whether this sale's price included inventory. Sale prices are taken as including inventory unless set to No." }}
      />

      <MultiplesCard
        result={result}
        selections={selections}
        editSelection={editSelection}
        notes={String(value('notes') ?? '')}
        setNotes={(next) => edit('notes', next)}
        locked={false}
      />

      <div style={{ ...CARD, maxWidth: '560px' }}>
        <div style={{ marginBottom: '6px' }}>
          <div style={cardTitle}>Indicated value</div>
          {hasPending && <div style={cardSubtitle}>Includes unsaved changes</div>}
          {result.indicatedValue === null && result.lines.some((line) => line.selected !== null) && Math.abs(result.weightTotal - 100) > 0.001 && (
            <div style={{ ...cardSubtitle, color: '#b91c1c', fontWeight: 600 }}>No value until the multiples&apos; weights total 100%.</div>
          )}
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            <tr>
              <td style={{ ...td, fontWeight: 700 }}>Indicated value, market approach</td>
              <td style={{ ...marketRight, fontWeight: 700 }}>{money(result.indicatedValue)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <MarketWarnings warnings={result.warnings} />
    </div>
  );
}
