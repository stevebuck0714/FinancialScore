'use client';

import { useMemo, useState } from 'react';
import { computeEarningsBase, normalizeEarningsBase } from '@/lib/business-valuation/earnings-base';
import { computeIncomeApproach, normalizeIncomeApproach } from '@/lib/business-valuation/income-approach';
import { normalizeDealTerms } from '@/lib/business-valuation/deal-terms';
import { computeMarketApproach, normalizeMarketApproach, type MarketApproach } from '@/lib/business-valuation/market-approach';
import { ComparableSalesCard, MarketSourceFields, MarketWarnings, MultiplesCard, marketFormFields, marketRight } from './MarketApproachSections';
import { CARD, button, cardSubtitle, cardTitle, money, pendingNote, td } from './styles';
import TabActions from './TabActions';

type Props = {
  engagement: any;
  snapshot: any;
  locked: boolean;
  saving: string | null;
  run: (label: string, body: Record<string, unknown>) => Promise<boolean>;
};

const checkboxLabel = { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '14px', color: '#1e293b' } as const;
const right = marketRight;

export default function MarketApproachTab({ engagement, snapshot, locked, saving, run }: Props) {
  const saved: MarketApproach = engagement.marketApproach;
  const [pending, setPending] = useState<Record<string, unknown>>({});
  const [justSaved, setJustSaved] = useState(false);
  const [importNote, setImportNote] = useState<string | null>(null);
  const hasPending = Object.keys(pending).length > 0;

  const value = (field: keyof MarketApproach) => (field in pending ? pending[field] : saved[field]);
  const edit = (field: keyof MarketApproach, next: unknown) => {
    setJustSaved(false);
    setPending((current) => ({ ...current, [field]: next }));
  };
  const { comparables, setComparables, selections, editSelection } = marketFormFields(value, edit);

  const preview = useMemo(() => normalizeMarketApproach({ ...saved, ...pending }), [saved, pending]);
  const earnings = useMemo(() => computeEarningsBase(normalizeEarningsBase(engagement.earningsBase), snapshot), [engagement.earningsBase, snapshot]);
  const balanceSheet = snapshot?.trailingTwelveMonths?.balanceSheet || null;
  const valuationDate: string | null = engagement.valuationDate ? String(engagement.valuationDate).slice(0, 10) : null;
  const result = useMemo(
    () => computeMarketApproach(preview, earnings, balanceSheet, { transactionStructure: engagement.transactionStructure, valuationDate }),
    [preview, earnings, balanceSheet, engagement.transactionStructure, valuationDate],
  );
  const incomeValue = useMemo(
    () =>
      computeIncomeApproach(normalizeIncomeApproach(engagement.incomeApproach), earnings, {
        transactionStructure: engagement.transactionStructure,
        balanceSheet,
        purchasePrice: normalizeDealTerms(engagement.dealTerms).purchasePrice,
      }).indicatedValue,
    [engagement.incomeApproach, engagement.transactionStructure, engagement.dealTerms, earnings, balanceSheet],
  );
  const isStock = engagement.transactionStructure === 'STOCK';

  const save = async () => {
    if (await run('market', { action: 'update-market-approach', marketApproach: pending })) {
      setPending({});
      setJustSaved(true);
      setImportNote(null);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '8px' }}>
      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
            <div style={cardTitle}>Market approach</div>
            <div style={cardSubtitle}>Completed sales of comparable private businesses. Import a CSV export from the data provider or enter sales by hand.</div>
          </div>
          <TabActions>
            {hasPending && <span style={pendingNote}>Unsaved changes</span>}
            <button
              type="button"
              disabled={!hasPending || Boolean(saving) || locked}
              onClick={() => void save()}
              style={{ ...button, background: !hasPending && justSaved ? '#16a34a' : button.background, opacity: !hasPending && !justSaved ? 0.55 : 1 }}
            >
              {saving === 'market' ? 'Saving…' : !hasPending && justSaved ? 'Saved' : 'Save'}
            </button>
          </TabActions>
        </div>
        <MarketSourceFields value={value} edit={edit} locked={locked} />
        <label style={{ ...checkboxLabel, marginTop: '8px', cursor: locked ? 'not-allowed' : 'pointer' }}>
          <input type="checkbox" disabled={locked} checked={Boolean(value('priceExcludesInventory'))} onChange={(event) => edit('priceExcludesInventory', event.target.checked)} style={{ margin: 0 }} />
          Sale prices exclude inventory (the company&apos;s inventory is added to the indicated value). Mark any sale that differs in its Inventory in price column.
        </label>
      </div>

      <ComparableSalesCard
        comparables={comparables}
        setComparables={setComparables}
        preview={preview}
        result={result}
        locked={locked}
        importNote={importNote}
        setImportNote={setImportNote}
      />

      <MultiplesCard
        result={result}
        selections={selections}
        editSelection={editSelection}
        notes={String(value('notes') ?? '')}
        setNotes={(next) => edit('notes', next)}
        locked={locked}
      />

      <div style={{ ...CARD, maxWidth: '560px' }}>
        <div style={{ marginBottom: '6px' }}>
          <div style={cardTitle}>Indicated value</div>
          <div style={cardSubtitle}>{hasPending ? 'Includes unsaved changes' : 'Market approach compared with the income approach'}</div>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            <tr><td style={td}>Weighted value from selected multiples</td><td style={right}>{money(result.operatingValue)}</td></tr>
            {result.inventory !== null && <tr><td style={td}>Plus inventory</td><td style={right}>{money(result.inventory)}</td></tr>}
            {isStock && <tr><td style={td}>Less interest-bearing debt</td><td style={right}>{money(result.debt === null ? null : -result.debt)}</td></tr>}
            {isStock && <tr><td style={td}>Plus cash</td><td style={right}>{money(result.cash)}</td></tr>}
            <tr><td style={{ ...td, fontWeight: 700 }}>Indicated value, market approach</td><td style={{ ...right, fontWeight: 700 }}>{money(result.indicatedValue)}</td></tr>
            <tr><td style={{ ...td, color: '#64748b' }}>{result.basis}</td><td style={td}></td></tr>
            <tr><td style={{ ...td, color: '#64748b' }}>Indicated value, income approach</td><td style={{ ...right, color: '#64748b' }}>{money(incomeValue)}</td></tr>
          </tbody>
        </table>
      </div>

      <MarketWarnings warnings={result.warnings} />
    </div>
  );
}
