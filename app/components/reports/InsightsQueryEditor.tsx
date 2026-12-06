'use client';

import React, { useEffect, useState } from 'react';

export type QueryField = {
  key: string;
  label: string;
  role: 'dimension' | 'measure' | 'date';
  type: string;
  aggregations: string[];
};

const OPERATORS = [
  { id: 'contains', label: 'contains' },
  { id: 'eq', label: 'equals' },
  { id: 'neq', label: 'does not equal' },
  { id: 'gt', label: 'greater than' },
  { id: 'gte', label: 'at least' },
  { id: 'lt', label: 'less than' },
  { id: 'lte', label: 'at most' },
];
const AGGREGATION_LABELS: Record<string, string> = { sum: 'Sum', avg: 'Average', min: 'Min', max: 'Max', count: 'Count', count_distinct: 'Distinct count' };
const TIME_GRAINS = ['day', 'week', 'month', 'quarter', 'year'];
const DATE_UNITS = ['day', 'week', 'month', 'quarter', 'year'];
const SKU_FIELDS = new Set(['itemSku', 'sku']);
const MAX_MEASURES = 6;
const MAX_COLUMNS = 16;
const MAX_FILTERS = 8;

const labelStyle: React.CSSProperties = { color: '#64748b', fontWeight: 700, paddingTop: '6px' };
const controlStyle: React.CSSProperties = { border: '1px solid #cbd5e1', borderRadius: '6px', padding: '5px 8px', fontSize: '12px', color: '#1e293b', background: '#fff' };
const rowStyle: React.CSSProperties = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '6px' };
const linkButtonStyle: React.CSSProperties = { border: 'none', background: 'none', color: '#1F70C1', fontSize: '12px', fontWeight: 700, cursor: 'pointer', padding: '2px 0' };
const removeButtonStyle: React.CSSProperties = { border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', color: '#64748b', fontSize: '12px', cursor: 'pointer', padding: '4px 8px' };

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function FieldSelect({ value, fields, onChange, allowNone }: { value: string; fields: QueryField[]; onChange: (key: string) => void; allowNone?: string }) {
  const known = fields.some((field) => field.key === value);
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)} style={controlStyle}>
      {allowNone !== undefined && <option value="">{allowNone}</option>}
      {!known && value && <option value={value}>{value}</option>}
      {fields.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
    </select>
  );
}

/** Edits a saved chart's query directly: fields, filters, dates, sorting, and limit. */
export default function InsightsQueryEditor({
  spec,
  fields,
  datasetLabel,
  busy,
  defaultOpen,
  onRun,
}: {
  spec: any;
  fields: QueryField[];
  datasetLabel: string;
  busy: boolean;
  defaultOpen: boolean;
  onRun: (spec: any) => void;
}) {
  const [draft, setDraft] = useState<any>(() => clone(spec));
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState('');

  useEffect(() => {
    setDraft(clone(spec));
    setJsonMode(false);
    setJsonError('');
  }, [spec]);

  const update = (change: (next: any) => void) => {
    setDraft((prev: any) => {
      const next = clone(prev);
      change(next);
      return next;
    });
  };

  const isAggregate = draft.mode === 'aggregate';
  const measureFields = fields.filter((field) => field.role === 'measure' || (field.role === 'dimension' && field.aggregations.length > 0));
  const dimensionFields = fields.filter((field) => field.role === 'dimension');
  const filterFields = fields.filter((field) => field.role !== 'date');
  const columnFields = fields;
  const dimension: string = isAggregate ? draft.dimensions?.[0] || '' : '';
  const canShowItemName = isAggregate && SKU_FIELDS.has(dimension) && !draft.timeGrain;
  const fieldLabel = (key: string) => fields.find((field) => field.key === key)?.label || key;

  const sortOptions: Array<{ key: string; label: string }> = isAggregate
    ? [
        ...(draft.measures || []).map((measure: any) => ({ key: measure.field, label: measure.label || fieldLabel(measure.field) })),
        ...(dimension ? [{ key: dimension, label: fieldLabel(dimension) }] : []),
        ...(draft.blends || []).flatMap((blend: any) => blend.measures.map((measure: any) => ({ key: measure.as || measure.field, label: measure.label || measure.as || measure.field }))),
        ...(draft.calculations || []).map((calculation: any) => ({ key: calculation.key, label: calculation.label })),
      ]
    : (draft.columns || []).map((key: string) => ({ key, label: fieldLabel(key) }));
  const sort = draft.sort?.[0] || null;

  const changed = JSON.stringify(draft) !== JSON.stringify(spec);

  const run = () => {
    if (!jsonMode) {
      onRun(draft);
      return;
    }
    try {
      const parsed = JSON.parse(jsonText);
      setJsonError('');
      onRun(parsed);
    } catch (error: any) {
      setJsonError(error?.message || 'The query is not valid JSON.');
    }
  };

  const closeJson = () => {
    try {
      setDraft(JSON.parse(jsonText));
      setJsonError('');
      setJsonMode(false);
    } catch (error: any) {
      setJsonError(error?.message || 'The query is not valid JSON.');
    }
  };

  const openJson = () => {
    setJsonText(JSON.stringify(draft, null, 2));
    setJsonError('');
    setJsonMode(true);
  };

  return (
    <details open={defaultOpen} style={{ marginTop: '12px', border: '1px solid #e2e8f0', borderRadius: '10px', background: '#f8fafc' }}>
      <summary style={{ cursor: 'pointer', padding: '10px 12px', fontSize: '12px', fontWeight: 800, color: '#334155' }}>Query</summary>
      {jsonMode ? (
        <div style={{ padding: '0 12px 12px' }}>
          <textarea
            value={jsonText}
            onChange={(event) => setJsonText(event.target.value)}
            rows={18}
            spellCheck={false}
            style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '10px', fontSize: '12px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', color: '#1e293b', background: '#fff' }}
          />
          {jsonError && <div style={{ color: '#991b1b', fontSize: '12px', fontWeight: 700, marginTop: '4px' }}>{jsonError}</div>}
        </div>
      ) : (
        <div style={{ padding: '0 12px 12px', display: 'grid', gridTemplateColumns: '140px minmax(0, 1fr)', rowGap: '8px', columnGap: '10px', fontSize: '12px' }}>
          <div style={labelStyle}>Dataset</div>
          <div style={{ color: '#1e293b', paddingTop: '6px' }}>{datasetLabel}</div>

          {isAggregate ? (
            <>
              <div style={labelStyle}>Measures</div>
              <div>
                {(draft.measures || []).map((measure: any, index: number) => {
                  const field = fields.find((item) => item.key === measure.field);
                  const aggregations = field?.aggregations.length ? field.aggregations : [measure.aggregation];
                  return (
                    <div key={index} style={rowStyle}>
                      <FieldSelect
                        value={measure.field}
                        fields={measureFields}
                        onChange={(key) => update((next) => {
                          const nextField = fields.find((item) => item.key === key);
                          const aggregation = nextField?.aggregations.includes(measure.aggregation) ? measure.aggregation : nextField?.aggregations[0] || 'sum';
                          next.measures[index] = { field: key, aggregation };
                        })}
                      />
                      <select value={measure.aggregation} onChange={(event) => update((next) => { next.measures[index].aggregation = event.target.value; })} style={controlStyle}>
                        {aggregations.map((aggregation) => <option key={aggregation} value={aggregation}>{AGGREGATION_LABELS[aggregation] || aggregation}</option>)}
                      </select>
                      {draft.measures.length > 1 && (
                        <button type="button" onClick={() => update((next) => { next.measures.splice(index, 1); })} style={removeButtonStyle}>Remove</button>
                      )}
                    </div>
                  );
                })}
                {draft.measures.length < MAX_MEASURES && measureFields.length > 0 && (
                  <button type="button" onClick={() => update((next) => { next.measures.push({ field: measureFields[0].key, aggregation: measureFields[0].aggregations[0] || 'sum' }); })} style={linkButtonStyle}>+ Add measure</button>
                )}
              </div>

              <div style={labelStyle}>Group by</div>
              <div style={rowStyle}>
                <FieldSelect
                  value={dimension}
                  fields={dimensionFields}
                  allowNone="None"
                  onChange={(key) => update((next) => {
                    next.dimensions = key ? [key] : [];
                    if (!SKU_FIELDS.has(key)) delete next.attributes;
                  })}
                />
                {canShowItemName && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.attributes?.includes('itemName'))}
                      onChange={(event) => update((next) => {
                        if (event.target.checked) next.attributes = ['itemName'];
                        else delete next.attributes;
                      })}
                    />
                    Show item name
                  </label>
                )}
              </div>

              <div style={labelStyle}>Time grain</div>
              <div style={rowStyle}>
                <select
                  value={draft.timeGrain || ''}
                  onChange={(event) => update((next) => {
                    if (event.target.value) {
                      next.timeGrain = event.target.value;
                      delete next.attributes;
                    } else {
                      delete next.timeGrain;
                    }
                  })}
                  style={controlStyle}
                >
                  <option value="">None</option>
                  {TIME_GRAINS.map((grain) => <option key={grain} value={grain}>{grain[0].toUpperCase() + grain.slice(1)}</option>)}
                </select>
              </div>
            </>
          ) : (
            <>
              <div style={labelStyle}>Columns</div>
              <div>
                {(draft.columns || []).map((column: string, index: number) => (
                  <div key={index} style={rowStyle}>
                    <FieldSelect value={column} fields={columnFields} onChange={(key) => update((next) => { next.columns[index] = key; })} />
                    {draft.columns.length > 1 && (
                      <button type="button" onClick={() => update((next) => { next.columns.splice(index, 1); })} style={removeButtonStyle}>Remove</button>
                    )}
                  </div>
                ))}
                {draft.columns.length < MAX_COLUMNS && columnFields.length > 0 && (
                  <button type="button" onClick={() => update((next) => { next.columns.push(columnFields[0].key); })} style={linkButtonStyle}>+ Add column</button>
                )}
              </div>
            </>
          )}

          <div style={labelStyle}>Filters</div>
          <div>
            {(draft.filters || []).map((filter: any, index: number) => (
              <div key={index} style={rowStyle}>
                <FieldSelect value={filter.field} fields={filterFields} onChange={(key) => update((next) => { next.filters[index].field = key; delete next.filters[index].fields; })} />
                <select value={filter.operator} onChange={(event) => update((next) => { next.filters[index].operator = event.target.value; })} style={controlStyle}>
                  {filter.operator === 'contains_any' && <option value="contains_any">contains (any of {filter.fields?.length || 1} fields)</option>}
                  {OPERATORS.map((operator) => <option key={operator.id} value={operator.id}>{operator.label}</option>)}
                </select>
                <input
                  type="text"
                  value={String(filter.value ?? '')}
                  onChange={(event) => update((next) => {
                    const raw = event.target.value;
                    const numeric = ['gt', 'gte', 'lt', 'lte'].includes(next.filters[index].operator) && raw.trim() !== '' && Number.isFinite(Number(raw));
                    next.filters[index].value = numeric ? Number(raw) : raw;
                  })}
                  style={{ ...controlStyle, minWidth: '160px' }}
                />
                <button type="button" onClick={() => update((next) => { next.filters.splice(index, 1); })} style={removeButtonStyle}>Remove</button>
              </div>
            ))}
            {(draft.filters || []).length < MAX_FILTERS && filterFields.length > 0 && (
              <button type="button" onClick={() => update((next) => { next.filters = [...(next.filters || []), { field: filterFields[0].key, operator: 'contains', value: '' }]; })} style={linkButtonStyle}>+ Add filter</button>
            )}
          </div>

          <div style={labelStyle}>Date range</div>
          <div style={rowStyle}>
            <select
              value={draft.dateRange?.type || ''}
              onChange={(event) => update((next) => {
                const field = next.dateRange?.field;
                if (event.target.value === 'relative') next.dateRange = { type: 'relative', amount: 12, unit: 'month', anchor: 'latest_data', ...(field ? { field } : {}) };
                else if (event.target.value === 'fixed') next.dateRange = { type: 'fixed', ...(field ? { field } : {}) };
                else delete next.dateRange;
              })}
              style={controlStyle}
            >
              <option value="">All dates</option>
              <option value="relative">Last</option>
              <option value="fixed">Between</option>
            </select>
            {draft.dateRange?.type === 'relative' && (
              <>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={draft.dateRange.amount}
                  onChange={(event) => update((next) => { next.dateRange.amount = Math.min(Math.max(Math.round(Number(event.target.value) || 1), 1), 120); })}
                  style={{ ...controlStyle, width: '70px' }}
                />
                <select value={draft.dateRange.unit} onChange={(event) => update((next) => { next.dateRange.unit = event.target.value; })} style={controlStyle}>
                  {DATE_UNITS.map((unit) => <option key={unit} value={unit}>{unit}s</option>)}
                </select>
                <select value={draft.dateRange.anchor} onChange={(event) => update((next) => { next.dateRange.anchor = event.target.value; })} style={controlStyle}>
                  <option value="latest_data">ending at the latest data</option>
                  <option value="today">ending today (EST)</option>
                </select>
              </>
            )}
            {draft.dateRange?.type === 'fixed' && (
              <>
                <input type="date" value={draft.dateRange.start || ''} onChange={(event) => update((next) => { if (event.target.value) next.dateRange.start = event.target.value; else delete next.dateRange.start; })} style={controlStyle} />
                <span style={{ color: '#64748b' }}>to</span>
                <input type="date" value={draft.dateRange.end || ''} onChange={(event) => update((next) => { if (event.target.value) next.dateRange.end = event.target.value; else delete next.dateRange.end; })} style={controlStyle} />
              </>
            )}
          </div>

          <div style={labelStyle}>Sort</div>
          <div style={rowStyle}>
            <select
              value={sort?.field || ''}
              onChange={(event) => update((next) => {
                next.sort = event.target.value ? [{ field: event.target.value, direction: next.sort?.[0]?.direction || 'desc' }] : [];
              })}
              style={controlStyle}
            >
              <option value="">Default</option>
              {sort && !sortOptions.some((option) => option.key === sort.field) && <option value={sort.field}>{sort.field}</option>}
              {sortOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
            </select>
            {sort && (
              <select value={sort.direction} onChange={(event) => update((next) => { next.sort[0].direction = event.target.value; })} style={controlStyle}>
                <option value="desc">Highest first</option>
                <option value="asc">Lowest first</option>
              </select>
            )}
          </div>

          <div style={labelStyle}>Row limit</div>
          <div style={rowStyle}>
            <input
              type="number"
              min={1}
              max={isAggregate ? 5000 : 500}
              value={draft.limit ?? ''}
              placeholder="Default"
              onChange={(event) => update((next) => {
                const value = Math.round(Number(event.target.value));
                if (event.target.value === '' || !Number.isFinite(value) || value < 1) delete next.limit;
                else next.limit = Math.min(value, isAggregate ? 5000 : 500);
              })}
              style={{ ...controlStyle, width: '90px' }}
            />
          </div>

          {(draft.blends?.length > 0 || draft.calculations?.length > 0) && (
            <>
              <div style={labelStyle}>Also uses</div>
              <div style={{ color: '#475569', paddingTop: '6px' }}>
                {(draft.blends || []).map((blend: any) => `${blend.dataset}: ${blend.measures.map((measure: any) => measure.as || measure.field).join(', ')}`).join('; ')}
                {draft.blends?.length > 0 && draft.calculations?.length > 0 ? '; ' : ''}
                {(draft.calculations || []).map((calculation: any) => calculation.label).join('; ')}
                <div style={{ fontSize: '11px', color: '#64748b' }}>Edit these in JSON, or ask for the change below.</div>
              </div>
            </>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: '10px', padding: '0 12px 12px', alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={run}
          disabled={busy || (!jsonMode && !changed)}
          style={{ padding: '8px 12px', border: 'none', borderRadius: '8px', background: busy || (!jsonMode && !changed) ? '#94a3b8' : '#1F70C1', color: 'white', fontSize: '12px', fontWeight: 700, cursor: busy || (!jsonMode && !changed) ? 'not-allowed' : 'pointer' }}
        >
          {busy ? 'Running...' : 'Run Query'}
        </button>
        {(changed || jsonMode) && (
          <button
            type="button"
            onClick={() => { setDraft(clone(spec)); setJsonMode(false); setJsonError(''); }}
            disabled={busy}
            style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', fontSize: '12px', fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer' }}
          >
            Reset
          </button>
        )}
        <button type="button" onClick={jsonMode ? closeJson : openJson} disabled={busy} style={linkButtonStyle}>
          {jsonMode ? 'Back to form' : 'Edit as JSON'}
        </button>
        <span style={{ fontSize: '11px', color: '#64748b' }}>Runs directly on your data; the AI is not used.</span>
      </div>
    </details>
  );
}
