'use client';

import { useRef, type ChangeEvent } from 'react';
import {
  EMPTY_COMPARABLE,
  MAX_COMPARABLES,
  adjustedPrice,
  comparableMultiple,
  importComparablesCsv,
  type Comparable,
  type MarketApproach,
  type MarketApproachResult,
  type MultipleKey,
  type MultipleSelection,
} from '@/lib/business-valuation/market-approach';
import NumberInput from './NumberInput';
import { CARD, button, cardSubtitle, cardTitle, fieldLabel, input, money, td, th } from './styles';

const newRowId = () => globalThis.crypto?.randomUUID?.() ?? `c${Date.now()}`;
const smallButton = { ...button, padding: '5px 10px', fontSize: '13px' };
export const marketTextarea = { ...input, height: 'auto', resize: 'vertical' as const, fontFamily: 'inherit' };
const ratio = (value: number | null | undefined) => (value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(2));
export const marketRight = { ...td, textAlign: 'right' as const };
const saleRow = { display: 'grid', gap: '0 8px', alignItems: 'end' } as const;
const resultValue = { height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', fontSize: '14px' } as const;

type MarketEdit = (field: keyof MarketApproach, next: unknown) => void;
type MarketValue = (field: keyof MarketApproach) => unknown;

/** Data source, edition, and search criteria fields. */
export function MarketSourceFields({ value, edit, locked }: { value: MarketValue; edit: MarketEdit; locked: boolean }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 260px) minmax(0, 180px) minmax(0, 1fr)', gap: '8px 16px', maxWidth: '1300px' }}>
      <label>
        <span style={fieldLabel}>Data source</span>
        <input type="text" disabled={locked} placeholder="e.g. BIZCOMPS, DealStats" value={String(value('dataSource') ?? '')} onChange={(event) => edit('dataSource', event.target.value)} style={input} />
      </label>
      <label>
        <span style={fieldLabel}>Edition or date pulled</span>
        <input type="text" disabled={locked} value={String(value('dataEdition') ?? '')} onChange={(event) => edit('dataEdition', event.target.value)} style={input} />
      </label>
      <label>
        <span style={fieldLabel}>Search criteria</span>
        <input
          type="text"
          disabled={locked}
          placeholder="Industry codes, revenue range, years, and region searched"
          value={String(value('searchCriteria') ?? '')}
          onChange={(event) => edit('searchCriteria', event.target.value)}
          style={input}
        />
      </label>
    </div>
  );
}

/** Comparable sales list with CSV import, add, exclude, and remove. */
export function ComparableSalesCard({
  comparables,
  setComparables,
  preview,
  result,
  locked,
  importNote,
  setImportNote,
  inventoryDefault = { label: 'Per setting', title: "Whether this sale's price included inventory. Per setting follows the checkbox above." },
}: {
  comparables: Comparable[];
  setComparables: (next: Comparable[]) => void;
  preview: MarketApproach;
  result: MarketApproachResult;
  locked: boolean;
  importNote: string | null;
  setImportNote: (note: string | null) => void;
  /** How the "Inventory in price" column names a sale that follows the form's default. */
  inventoryDefault?: { label: string; title: string };
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  const onImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const imported = importComparablesCsv(await file.text());
    if (imported.error) {
      setImportNote(imported.error);
      return;
    }
    const room = MAX_COMPARABLES - comparables.length;
    const added = imported.comparables.slice(0, Math.max(0, room));
    setComparables([...comparables, ...added]);
    setImportNote(
      [
        `Added ${added.length} sale${added.length === 1 ? '' : 's'} from ${file.name}.`,
        imported.skippedRows ? `${imported.skippedRows} row${imported.skippedRows === 1 ? '' : 's'} without a sale price skipped.` : '',
        added.length < imported.comparables.length ? `${imported.comparables.length - added.length} not added (limit ${MAX_COMPARABLES}).` : '',
        `Columns used: ${imported.matchedColumns.join(', ')}.`,
        imported.ignoredColumns.length ? `Ignored: ${imported.ignoredColumns.join(', ')}.` : '',
        'Review, then Save.',
      ]
        .filter(Boolean)
        .join(' '),
    );
  };

  const updateComparable = (index: number, patch: Partial<Record<keyof Comparable, unknown>>) =>
    setComparables(comparables.map((row, i) => (i === index ? ({ ...row, ...patch } as Comparable) : row)));

  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
          <div style={cardTitle}>Comparable sales</div>
          <div style={cardSubtitle}>
            {comparables.length} sale{comparables.length === 1 ? '' : 's'}, {result.includedCount} included. Exclude a sale with a reason instead of deleting it.
          </div>
        </div>
        {!locked && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
            <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={(event) => void onImport(event)} style={{ display: 'none' }} />
            <button type="button" onClick={() => fileRef.current?.click()} style={{ ...smallButton, background: '#64748b' }}>Import CSV</button>
            <button
              type="button"
              disabled={comparables.length >= MAX_COMPARABLES}
              onClick={() =>
                setComparables([
                  ...comparables,
                  { ...EMPTY_COMPARABLE, id: newRowId() },
                ])
              }
              style={smallButton}
            >
              Add sale
            </button>
          </div>
        )}
      </div>
      {importNote && <div style={{ fontSize: '14px', color: '#1e3a8a', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '4px', padding: '4px 8px', marginBottom: '6px' }}>{importNote}</div>}
      {comparables.length === 0 ? (
        <div style={{ fontSize: '14px', color: '#64748b' }}>
          No sales yet. The CSV needs a header row; recognized columns include Sale date, Description, NAICS, Location, Revenue, SDE, EBITDA, Sale price, Inventory included, Inventory, Real estate included,
          Real estate value, Asset or stock, Down payment, and Seller financing.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: '1360px' }}>
            {comparables.map((row, index) => {
              const normalized = preview.comparables[index];
              const adjusted = normalized ? adjustedPrice(normalized, preview.priceExcludesInventory) : null;
              const unpriced = !(Number(normalized?.price) > 0);
              const shade = row.included ? (index % 2 === 1 ? '#f8fafc' : '#fff') : '#f1f5f9';
              return (
                <div
                  key={row.id}
                  style={{ display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', gap: '0 8px', padding: '6px 6px 8px', background: shade, color: row.included ? undefined : '#94a3b8', borderTop: index === 0 ? '1px solid #e2e8f0' : undefined, borderBottom: '1px solid #e2e8f0' }}
                >
                  <label style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', gridRow: 'span 2' }}>
                    <span style={fieldLabel}>Use</span>
                    <input type="checkbox" disabled={locked} checked={row.included} onChange={(event) => updateComparable(index, { included: event.target.checked })} style={{ margin: '4px 0 0' }} />
                  </label>
                  <div style={{ ...saleRow, gridTemplateColumns: '110px minmax(320px, 1fr) 90px 170px 110px 90px 90px 230px' }}>
                    <label>
                      <span style={fieldLabel}>Sale date</span>
                      <input type="text" disabled={locked} placeholder="YYYY-MM-DD" value={row.saleDate ?? ''} onChange={(event) => updateComparable(index, { saleDate: event.target.value })} style={input} />
                    </label>
                    <label>
                      <span style={fieldLabel}>Description</span>
                      <input type="text" disabled={locked} value={row.description} onChange={(event) => updateComparable(index, { description: event.target.value })} style={input} />
                    </label>
                    <label>
                      <span style={fieldLabel}>NAICS</span>
                      <input type="text" disabled={locked} value={row.industryCode ?? ''} onChange={(event) => updateComparable(index, { industryCode: event.target.value })} style={input} />
                    </label>
                    <label>
                      <span style={fieldLabel}>Location</span>
                      <input type="text" disabled={locked} value={row.location ?? ''} onChange={(event) => updateComparable(index, { location: event.target.value })} style={input} />
                    </label>
                    <label>
                      <span style={fieldLabel}>Asset or stock</span>
                      <select disabled={locked} value={row.saleStructure ?? ''} onChange={(event) => updateComparable(index, { saleStructure: event.target.value || null })} style={input}>
                        <option value="">—</option>
                        <option value="ASSET">Asset</option>
                        <option value="STOCK">Stock</option>
                      </select>
                    </label>
                    <label>
                      <span style={fieldLabel}>Down payment</span>
                      <NumberInput kind="percent" disabled={locked} value={row.downPaymentPct ?? ''} onChange={(next) => updateComparable(index, { downPaymentPct: next })} />
                    </label>
                    <label>
                      <span style={fieldLabel}>Seller financed</span>
                      <NumberInput kind="percent" disabled={locked} value={row.sellerFinancedPct ?? ''} onChange={(next) => updateComparable(index, { sellerFinancedPct: next })} />
                    </label>
                    {row.included ? (
                      <div />
                    ) : (
                      <label>
                        <span style={fieldLabel}>Reason excluded</span>
                        <input type="text" disabled={locked} placeholder="Why it is not comparable" value={row.exclusionReason ?? ''} onChange={(event) => updateComparable(index, { exclusionReason: event.target.value })} style={input} />
                      </label>
                    )}
                  </div>
                  <div style={{ ...saleRow, marginTop: '6px', gridTemplateColumns: '110px 110px 110px 110px 110px 105px 80px 115px 110px 70px 75px 70px minmax(60px, 1fr)' }}>
                    <label>
                      <span style={fieldLabel}>Revenue</span>
                      <NumberInput disabled={locked} value={row.revenue ?? ''} onChange={(next) => updateComparable(index, { revenue: next })} />
                    </label>
                    <label>
                      <span style={fieldLabel}>SDE</span>
                      <NumberInput disabled={locked} value={row.sde ?? ''} onChange={(next) => updateComparable(index, { sde: next })} />
                    </label>
                    <label>
                      <span style={fieldLabel}>EBITDA</span>
                      <NumberInput disabled={locked} value={row.ebitda ?? ''} onChange={(next) => updateComparable(index, { ebitda: next })} />
                    </label>
                    <label>
                      <span style={fieldLabel}>Sale price</span>
                      <NumberInput disabled={locked} value={row.price || ''} onChange={(next) => updateComparable(index, { price: next })} style={unpriced ? { borderColor: '#f59e0b' } : undefined} />
                    </label>
                    <label title={inventoryDefault.title}>
                      <span style={fieldLabel}>Inventory in price</span>
                      <select
                        disabled={locked}
                        value={row.inventoryInPrice === null || row.inventoryInPrice === undefined ? '' : row.inventoryInPrice ? 'yes' : 'no'}
                        onChange={(event) => updateComparable(index, { inventoryInPrice: event.target.value === '' ? null : event.target.value === 'yes' })}
                        style={input}
                      >
                        <option value="">{inventoryDefault.label}</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </label>
                    <label>
                      <span style={fieldLabel}>Inventory</span>
                      <NumberInput disabled={locked} value={row.inventoryAmount ?? ''} onChange={(next) => updateComparable(index, { inventoryAmount: next })} />
                    </label>
                    <label title="The sale price included real estate">
                      <span style={{ ...fieldLabel, whiteSpace: 'nowrap' }}>Real estate in price</span>
                      <span style={{ display: 'flex', height: '28px', alignItems: 'center', justifyContent: 'center' }}>
                        <input type="checkbox" disabled={locked} checked={Boolean(row.realEstateInPrice)} onChange={(event) => updateComparable(index, { realEstateInPrice: event.target.checked })} style={{ margin: 0 }} />
                      </span>
                    </label>
                    <label>
                      <span style={fieldLabel}>Real estate value</span>
                      <NumberInput disabled={locked || !row.realEstateInPrice} value={row.realEstateValue ?? ''} onChange={(next) => updateComparable(index, { realEstateValue: next })} />
                    </label>
                    <div title={unpriced ? 'Enter the sale price; the tab cannot be saved without it' : adjusted?.problem ? 'Not used in the multiples; see the warnings below' : 'Sale price with inventory put on the same basis as the other sales and real estate removed; the multiples use it'}>
                      <span style={{ ...fieldLabel, textAlign: 'right' }}>Adjusted price</span>
                      <div style={{ ...resultValue, fontWeight: adjusted && adjusted.price !== normalized?.price ? 600 : 400, color: unpriced || adjusted?.problem ? '#b45309' : undefined }}>
                        {unpriced ? 'Needs price' : adjusted?.price !== null && adjusted?.price !== undefined ? money(adjusted.price) : adjusted?.problem ? 'Needs amount' : '—'}
                      </div>
                    </div>
                    <div>
                      <span style={{ ...fieldLabel, textAlign: 'right' }}>P/SDE</span>
                      <div style={resultValue}>{ratio(normalized ? comparableMultiple(normalized, 'sde', preview.priceExcludesInventory) : null)}</div>
                    </div>
                    <div>
                      <span style={{ ...fieldLabel, textAlign: 'right' }}>P/EBITDA</span>
                      <div style={resultValue}>{ratio(normalized ? comparableMultiple(normalized, 'ebitda', preview.priceExcludesInventory) : null)}</div>
                    </div>
                    <div>
                      <span style={{ ...fieldLabel, textAlign: 'right' }}>P/Rev</span>
                      <div style={resultValue}>{ratio(normalized ? comparableMultiple(normalized, 'revenue', preview.priceExcludesInventory) : null)}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
                      {!locked && (
                        <button
                          type="button"
                          onClick={() => setComparables(comparables.filter((_, i) => i !== index))}
                          style={{ border: 0, background: 'transparent', color: '#b91c1c', cursor: 'pointer', fontSize: '14px', fontWeight: 600, height: '28px' }}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Statistics per multiple, with the selected multiple, weight, and reason for each. */
export function MultiplesCard({
  result,
  selections,
  editSelection,
  notes,
  setNotes,
  locked,
}: {
  result: MarketApproachResult;
  selections: Partial<Record<MultipleKey, MultipleSelection>>;
  editSelection: (key: MultipleKey, patch: Partial<Record<keyof MultipleSelection, unknown>>) => void;
  notes: string;
  setNotes: (next: string) => void;
  locked: boolean;
}) {
  const weightsOff = Math.abs(result.weightTotal - 100) > 0.001;
  const formatWeight = (value: number) => `${Number(value.toFixed(2)).toLocaleString('en-US')}%`;
  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '6px' }}>
        <div style={cardTitle}>Multiples</div>
        <div style={cardSubtitle}>Statistics from the included sales. Select a multiple for each measure you rely on and weight them to 100%.</div>
      </div>
      <table style={{ width: '100%', maxWidth: '1300px', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>Multiple</th>
            <th style={{ ...th, textAlign: 'right' }}>Sales</th>
            <th style={{ ...th, textAlign: 'right' }}>Low</th>
            <th style={{ ...th, textAlign: 'right' }}>Lower quartile</th>
            <th style={{ ...th, textAlign: 'right' }}>Median</th>
            <th style={{ ...th, textAlign: 'right' }}>Upper quartile</th>
            <th style={{ ...th, textAlign: 'right' }}>High</th>
            <th style={{ ...th, width: '90px', textAlign: 'right' }}>Selected</th>
            <th style={{ ...th, textAlign: 'right' }}>Company figure</th>
            <th style={{ ...th, textAlign: 'right' }}>Indication</th>
            <th style={{ ...th, width: '80px', textAlign: 'right' }}>Weight</th>
            <th style={{ ...th, width: '28%' }}>Reason for the selected multiple</th>
          </tr>
        </thead>
        <tbody>
          {result.lines.map((line) => (
            <tr key={line.key}>
              <td style={td}>{line.label}</td>
              <td style={marketRight}>{line.stats?.count ?? 0}</td>
              <td style={marketRight}>{ratio(line.stats?.min)}</td>
              <td style={marketRight}>{ratio(line.stats?.q1)}</td>
              <td style={{ ...marketRight, fontWeight: 600 }}>{ratio(line.stats?.median)}</td>
              <td style={marketRight}>{ratio(line.stats?.q3)}</td>
              <td style={marketRight}>{ratio(line.stats?.max)}</td>
              <td style={td}>
                <NumberInput kind="number" disabled={locked} placeholder={line.stats ? ratio(line.stats.median) : ''} value={selections[line.key]?.multiple ?? ''} onChange={(next) => editSelection(line.key, { multiple: next })} />
              </td>
              <td style={marketRight} title={line.metricLabel}>{money(line.companyMetric)}</td>
              <td style={marketRight}>{money(line.indication)}</td>
              <td style={td}>
                <NumberInput
                  kind="percent"
                  disabled={locked || (line.selected === null && !line.stats)}
                  placeholder={line.selected !== null ? `${line.weight}%` : ''}
                  value={selections[line.key]?.weight ?? ''}
                  onChange={(next) =>
                    editSelection(line.key, line.selected === null && line.stats ? { weight: next, multiple: line.stats.median.toFixed(2) } : { weight: next })
                  }
                />
              </td>
              <td style={td}>
                <textarea rows={1} disabled={locked} value={selections[line.key]?.reason ?? ''} onChange={(event) => editSelection(line.key, { reason: event.target.value })} style={marketTextarea} />
              </td>
            </tr>
          ))}
        </tbody>
        {result.lines.some((line) => line.selected !== null) && (
          <tfoot>
            <tr>
              <td colSpan={10} style={{ ...td, textAlign: 'right', fontWeight: 700, borderBottom: 0 }}>Total weight</td>
              <td style={{ ...marketRight, fontWeight: 700, borderBottom: 0, color: weightsOff ? '#b91c1c' : '#166534' }}>{formatWeight(result.weightTotal)}</td>
              <td style={{ ...td, borderBottom: 0, color: '#b91c1c', fontWeight: 600 }}>
                {weightsOff && `Weights must total 100%. Adjust them by ${formatWeight(Math.abs(100 - result.weightTotal))}.`}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
      <label style={{ display: 'block', marginTop: '8px', maxWidth: '1300px' }}>
        <span style={fieldLabel}>Notes on comparability</span>
        <textarea rows={2} disabled={locked} value={notes} onChange={(event) => setNotes(event.target.value)} style={marketTextarea} />
      </label>
    </div>
  );
}

export function MarketWarnings({ warnings, title = 'Check before relying on the market approach' }: { warnings: string[]; title?: string }) {
  if (warnings.length === 0) return null;
  return (
    <div style={{ ...CARD, background: '#fffbeb', borderColor: '#fde68a' }}>
      <div style={{ fontSize: '15px', fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>{title}</div>
      {warnings.map((warning) => (
        <div key={warning} style={{ fontSize: '14px', color: '#78350f' }}>• {warning}</div>
      ))}
    </div>
  );
}

/** Comparable and multiple-selection accessors over a market approach form's pending edits. */
export function marketFormFields(value: MarketValue, edit: MarketEdit) {
  const comparables = (value('comparables') as Comparable[]) || [];
  const setComparables = (next: Comparable[]) => edit('comparables', next);
  const selections = (value('selections') as Partial<Record<MultipleKey, MultipleSelection>>) || {};
  const editSelection = (key: MultipleKey, patch: Partial<Record<keyof MultipleSelection, unknown>>) =>
    edit('selections', { ...selections, [key]: { multiple: selections[key]?.multiple ?? null, weight: selections[key]?.weight ?? null, reason: selections[key]?.reason ?? null, ...patch } });
  return { comparables, setComparables, selections, editSelection };
}
