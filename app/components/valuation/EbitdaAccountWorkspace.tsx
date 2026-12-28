'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SDE_BUCKET_SHORT_LABELS, SDE_LINE_ITEMS } from '@/lib/sde/adjustment-line-items';
import { formatMonthShort } from '@/lib/date-utils';
import {
  BUCKET_CHIP_COLORS,
  EbitdaAccountList,
  EbitdaAssignmentPicker,
  fmtMoney,
  useEbitdaCtx,
  type AccountListEntry,
  type AdjustmentAccount,
} from './EbitdaAdjustmentsPanel';

type AccountTransaction = {
  date: string;
  type: string;
  num: string;
  name: string;
  memo: string;
  amount: number;
};

type TransactionsResponse = {
  mappingId: string;
  window: { start: string; end: string };
  available: boolean;
  source: 'gl_transaction_fact' | 'qbd_general_ledger' | null;
  reason: string | null;
  transactions: AccountTransaction[];
  total: number;
  truncated: boolean;
};

type TransactionsEntry = { data: TransactionsResponse | null; error: string | null };

// Below this workspace width the detail panel opens as a drawer instead of a third column.
const THREE_COLUMN_MIN_WIDTH = 1150;
const PAGE_SIZE = 200;
const NO_NAME = '(no name)';

const stickyColumn: React.CSSProperties = {
  position: 'sticky',
  top: '12px',
  alignSelf: 'start',
  height: 'calc(100vh / var(--app-scale, 1) - 24px)',
  minWidth: 0,
};

/**
 * SDE Analysis working layout: adjustment cards (children) in column 1, the
 * account list in column 2, and the selected account's detail in column 3.
 */
export const EbitdaWorkspace: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ctx = useEbitdaCtx();
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [results, setResults] = useState<Record<string, TransactionsEntry>>({});

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const companyId = ctx.api?.companyId ?? null;
  const asOfMonth = ctx.api?.asOfMonth ?? null;
  const selected = useMemo(
    () => (ctx.selectedMappingId ? ctx.api?.allAccounts?.find((a) => a.mappingId === ctx.selectedMappingId) ?? null : null),
    [ctx.api, ctx.selectedMappingId],
  );
  const resultKey = selected && companyId && asOfMonth ? `${companyId}|${asOfMonth}|${selected.mappingId}` : null;
  const entry = resultKey ? results[resultKey] : undefined;

  useEffect(() => {
    if (!resultKey || !selected || !companyId || !asOfMonth || entry) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ companyId, mappingId: selected.mappingId, asOfMonth });
    fetch(`/api/sde/account-transactions?${params.toString()}`, { cache: 'no-store', signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        return body as TransactionsResponse;
      })
      .then((data) => setResults((prev) => ({ ...prev, [resultKey]: { data, error: null } })))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setResults((prev) => ({ ...prev, [resultKey]: { data: null, error: e instanceof Error ? e.message : String(e) } }));
      });
    return () => controller.abort();
  }, [resultKey, selected, companyId, asOfMonth, entry]);

  const retry = useCallback(() => {
    if (!resultKey) return;
    setResults((prev) => {
      const next = { ...prev };
      delete next[resultKey];
      return next;
    });
  }, [resultKey]);

  const inline = Boolean(selected) && width >= THREE_COLUMN_MIN_WIDTH;
  const detail = selected ? (
    <EbitdaAccountDetail key={selected.mappingId} account={selected} entry={entry} onRetry={retry} />
  ) : null;

  return (
    <>
      <div
        ref={gridRef}
        style={{
          display: 'grid',
          gridTemplateColumns: inline
            ? 'minmax(0, 25fr) minmax(0, 35fr) minmax(0, 40fr)'
            : 'minmax(0, 25fr) minmax(0, 75fr)',
          gap: '12px',
          alignItems: 'start',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 }}>{children}</div>
        <div style={stickyColumn}>
          <EbitdaAccountList />
        </div>
        {inline && <div style={stickyColumn}>{detail}</div>}
      </div>
      {selected && !inline && (
        <div
          role="dialog"
          aria-label={`Transactions for ${selected.accountName}`}
          style={{
            position: 'fixed',
            top: 0,
            right: 0,
            bottom: 0,
            width: 'min(560px, 94vw / var(--app-scale, 1))',
            zIndex: 1000,
            padding: '12px',
            boxSizing: 'border-box',
            background: '#f8fafc',
            boxShadow: '-8px 0 24px rgba(15, 23, 42, 0.18)',
          }}
        >
          {detail}
        </div>
      )}
    </>
  );
};

function serverDetail(buckets: Array<{ accounts: AdjustmentAccount[] }> | undefined, mappingId: string): AdjustmentAccount | null {
  for (const b of buckets || []) {
    const found = b.accounts.find((a) => a.mappingId === mappingId);
    if (found) return found;
  }
  return null;
}

const iconButton: React.CSSProperties = {
  width: '26px',
  height: '26px',
  padding: 0,
  border: '1px solid #cbd5e1',
  borderRadius: '4px',
  background: 'white',
  color: '#334155',
  fontSize: '14px',
  cursor: 'pointer',
};

const EbitdaAccountDetail: React.FC<{
  account: AccountListEntry;
  entry: TransactionsEntry | undefined;
  onRetry: () => void;
}> = ({ account, entry, onRetry }) => {
  const ctx = useEbitdaCtx();
  const { railAccounts, setSelectedMappingId } = ctx;
  const id = account.mappingId;
  const eff = ctx.effectiveBucket(id, account.sdeAdjustmentBucket);
  const effLine = ctx.effectiveLineItem(id, account.sdeAdjustmentLineItem);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickerOpen = pinnedOpen || hoverOpen;
  const scheduleHover = (open: boolean) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHoverOpen(open), open ? 150 : 300);
  };
  const closePicker = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setPinnedOpen(false);
    setHoverOpen(false);
  };
  useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);

  const index = railAccounts.findIndex((a) => a.mappingId === id);
  const step = useCallback(
    (dir: 1 | -1) => {
      if (railAccounts.length === 0) return;
      const next = index === -1 ? railAccounts[0] : railAccounts[index + dir];
      if (next) setSelectedMappingId(next.mappingId);
    },
    [railAccounts, index, setSelectedMappingId],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'Escape') {
        setSelectedMappingId(null);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        step(e.key === 'ArrowDown' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, setSelectedMappingId]);

  const dirty = ctx.isMappingDirty(id);
  const otherDirty = Math.max(0, ctx.dirtyCount - (dirty ? 1 : 0));
  const saving = ctx.saving || ctx.pageSaveStatus === 'saving';
  const saveFailed = ctx.pageSaveStatus === 'error' || Boolean(ctx.saveMessage?.startsWith('Save failed'));
  const [justSaved, setJustSaved] = useState(false);
  const handleSaveClick = async () => {
    setJustSaved(false);
    if (await ctx.savePage()) setJustSaved(true);
  };

  const server = serverDetail(ctx.api?.buckets, id);
  const pct = ctx.ownerPctEdits[id] ?? server?.ownerPercent ?? 0;
  const ownerAmt = (account.ltm * pct) / 100;
  const mode = ctx.effectiveOwnerMode(id, server?.ownerMode);
  const lineLabel = eff && effLine ? SDE_LINE_ITEMS[eff].find((li) => li.key === effLine)?.label : null;
  const activeModeStyle: React.CSSProperties = { borderColor: '#2563eb', boxShadow: '0 0 0 1px #2563eb inset' };
  const numberInput: React.CSSProperties = {
    width: '100%',
    padding: '4px 6px',
    border: '1px solid #cbd5e1',
    borderRadius: '4px',
    fontSize: '14px',
    textAlign: 'right',
    fontFamily: 'monospace',
    boxSizing: 'border-box',
  };

  return (
    <div
      style={{
        border: '1px solid #e2e8f0',
        borderRadius: '8px',
        padding: '10px',
        height: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        background: 'white',
        minHeight: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: '16px', fontWeight: 700, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={account.accountName}>
            {(account.accountCode || account.accountId) && (
              <span style={{ color: '#94a3b8', fontFamily: 'monospace', fontWeight: 500, marginRight: '6px' }}>
                {account.accountCode || account.accountId}
              </span>
            )}
            {account.accountName}
          </div>
          <div style={{ fontSize: '13px', color: '#64748b', marginTop: '2px' }}>
            {account.category === 'Revenue' ? 'Income' : account.category} · mapped to {account.targetField} · LTM{' '}
            <strong style={{ color: '#0f172a', fontFamily: 'monospace' }}>{fmtMoney(account.ltm)}</strong>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          <span style={{ fontSize: '13px', color: '#94a3b8', marginRight: '2px' }}>
            {index === -1 ? '' : `${index + 1} of ${railAccounts.length}`}
          </span>
          <button type="button" style={iconButton} onClick={() => step(-1)} disabled={index <= 0} title="Previous account (↑)">
            ↑
          </button>
          <button
            type="button"
            style={iconButton}
            onClick={() => step(1)}
            disabled={index !== -1 && index >= railAccounts.length - 1}
            title="Next account (↓)"
          >
            ↓
          </button>
          <button type="button" style={iconButton} onClick={() => setSelectedMappingId(null)} title="Close (Esc)">
            ×
          </button>
        </div>
      </div>

      {(dirty || saving || saveFailed || (justSaved && ctx.dirtyCount === 0)) && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '6px 8px',
            borderRadius: '6px',
            fontSize: '13px',
            ...(saveFailed
              ? { background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }
              : dirty || saving
                ? { background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e' }
                : { background: '#ecfdf3', border: '1px solid #86efac', color: '#166534' }),
          }}
        >
          <span>
            {saving
              ? 'Saving…'
              : saveFailed
                ? ctx.saveMessage?.startsWith('Save failed') ? ctx.saveMessage : 'Save failed.'
                : dirty
                  ? `Unsaved changes to this account${otherDirty > 0 ? ` (plus ${otherDirty} other change${otherDirty === 1 ? '' : 's'} on this page)` : ''}.`
                  : '✓ Saved'}
          </span>
          {(dirty || saveFailed) && !saving && (
            <button
              type="button"
              onClick={handleSaveClick}
              style={{ padding: '4px 12px', fontSize: '14px', fontWeight: 700, border: '1px solid #1f70c1', borderRadius: '4px', background: '#1f70c1', color: 'white', cursor: 'pointer', flexShrink: 0 }}
            >
              {saveFailed ? 'Retry save' : 'Save'}
            </button>
          )}
        </div>
      )}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px', background: '#f8fafc' }}>
        <div
          onMouseEnter={() => scheduleHover(true)}
          onMouseLeave={() => scheduleHover(false)}
          style={{ position: 'relative', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: eff ? '8px' : 0 }}
        >
          <div style={{ fontSize: '13px', color: '#475569', minWidth: 0 }}>
            <span style={{ fontWeight: 700, color: '#334155', marginRight: '6px' }}>Adjustment</span>
            {eff ? (
              <span
                style={{
                  fontSize: '13px',
                  fontWeight: 700,
                  padding: '1px 8px',
                  borderRadius: '8px',
                  background: BUCKET_CHIP_COLORS[eff].bg,
                  color: BUCKET_CHIP_COLORS[eff].fg,
                }}
              >
                {SDE_BUCKET_SHORT_LABELS[eff]}
                {lineLabel ? ` · ${lineLabel}` : ''}
              </span>
            ) : (
              <span style={{ color: '#94a3b8', fontStyle: 'italic' }}>Not an adjustment</span>
            )}
          </div>
          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => (pickerOpen ? closePicker() : setPinnedOpen(true))}
              aria-expanded={pickerOpen}
              style={{ padding: '3px 8px', fontSize: '13px', fontWeight: 600, border: '1px solid #cbd5e1', borderRadius: '4px', background: pickerOpen ? '#dbeafe' : 'white', cursor: 'pointer' }}
            >
              {eff ? 'Change' : 'Assign'} {pickerOpen ? '▴' : '▾'}
            </button>
            {eff && (
              <button
                type="button"
                onClick={() => {
                  ctx.handleUnassign(id);
                  closePicker();
                }}
                style={{ padding: '3px 8px', fontSize: '13px', fontWeight: 600, color: '#dc2626', border: '1px solid #fecaca', borderRadius: '4px', background: 'white', cursor: 'pointer' }}
              >
                Remove
              </button>
            )}
          </div>
          {pickerOpen && (
            <div
              style={{
                position: 'absolute',
                top: '100%',
                left: '-9px',
                right: '-9px',
                zIndex: 20,
                paddingTop: '6px',
              }}
            >
              <div style={{ padding: '8px', background: 'white', border: '1px solid #cbd5e1', borderRadius: '6px', boxShadow: '0 8px 20px rgba(15, 23, 42, 0.15)' }}>
                <EbitdaAssignmentPicker account={account} onPicked={closePicker} />
              </div>
            </div>
          )}
        </div>
        {eff && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <label style={{ fontSize: '13px', color: '#64748b' }}>
                Percent of LTM
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="any"
                  value={Number(pct.toFixed(2))}
                  onChange={(e) => ctx.handleChangePct(id, Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                  style={{ ...numberInput, ...(mode === 'PERCENT' && ownerAmt > 0 ? activeModeStyle : null) }}
                />
              </label>
              <label style={{ fontSize: '13px', color: '#64748b' }}>
                Adjustment $
                <input
                  type="number"
                  min={0}
                  max={Math.round(account.ltm)}
                  step="any"
                  value={Math.round(ownerAmt)}
                  onChange={(e) => ctx.handleChangeAmount(id, Math.max(0, Number(e.target.value) || 0), account.ltm)}
                  style={{
                    ...numberInput,
                    fontWeight: 600,
                    color: ownerAmt > 0 ? '#059669' : '#475569',
                    ...(mode === 'AMOUNT' && ownerAmt > 0 ? activeModeStyle : null),
                  }}
                />
              </label>
            </div>
            <textarea
              rows={2}
              value={ctx.noteEdits[id] ?? server?.note ?? ''}
              onChange={(e) => ctx.handleChangeNote(id, e.target.value)}
              placeholder="Reason for this adjustment (shown in the Adjustment Summary)"
              maxLength={1000}
              style={{ width: '100%', minHeight: '48px', padding: '6px 8px', border: '1px solid #e2e8f0', borderRadius: '4px', fontSize: '14px', fontFamily: 'inherit', lineHeight: 1.4, color: '#475569', boxSizing: 'border-box', resize: 'vertical' }}
            />
          </div>
        )}
      </div>

      <AccountTransactions account={account} months={ctx.api?.ltmWindow?.months ?? []} entry={entry} onRetry={onRetry} />
    </div>
  );
};

function formatTxnDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return y && m && d ? `${m}/${d}/${y.slice(2)}` : ymd;
}

type SortKey = 'date' | 'amount';

const AccountTransactions: React.FC<{
  account: AccountListEntry;
  months: string[];
  entry: TransactionsEntry | undefined;
  onRetry: () => void;
}> = ({ account, months, entry, onRetry }) => {
  const [month, setMonth] = useState<string | null>(null);
  const [nameFilter, setNameFilter] = useState<string | null>(null);
  const [view, setView] = useState<'list' | 'names'>('list');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'date', desc: true });
  const [limit, setLimit] = useState(PAGE_SIZE);

  const monthly = useMemo(() => {
    const raw = account.ltmMonthly ?? [];
    const sign = raw.reduce((s, v) => s + v, 0) < 0 ? -1 : 1;
    return months.map((m, i) => ({ month: m, value: (raw[i] ?? 0) * sign }));
  }, [account.ltmMonthly, months]);
  const maxAbs = Math.max(1, ...monthly.map((m) => Math.abs(m.value)));

  const transactions = useMemo(() => entry?.data?.transactions ?? [], [entry]);
  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      if (month && !t.date.startsWith(month)) return false;
      if (!q) return true;
      return [t.type, t.num, t.name, t.memo, String(t.amount)].some((v) => v.toLowerCase().includes(q));
    });
  }, [transactions, month, search]);

  const rows = useMemo(() => {
    const list = nameFilter ? scoped.filter((t) => (t.name || NO_NAME) === nameFilter) : scoped;
    const dir = sort.desc ? -1 : 1;
    return [...list].sort((a, b) =>
      sort.key === 'amount' ? (a.amount - b.amount) * dir : a.date < b.date ? -dir : a.date > b.date ? dir : 0,
    );
  }, [scoped, nameFilter, sort]);

  const groups = useMemo(() => {
    const map = new Map<string, { name: string; count: number; total: number }>();
    for (const t of scoped) {
      const name = t.name || NO_NAME;
      const g = map.get(name) ?? { name, count: 0, total: 0 };
      g.count += 1;
      g.total += t.amount;
      map.set(name, g);
    }
    return [...map.values()].sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  }, [scoped]);

  const rowsTotal = rows.reduce((s, t) => s + t.amount, 0);
  const toggleSort = (key: SortKey) => setSort((prev) => (prev.key === key ? { key, desc: !prev.desc } : { key, desc: true }));
  const sortArrow = (key: SortKey) => (sort.key === key ? (sort.desc ? ' ▾' : ' ▴') : '');
  const data = entry?.data ?? null;
  const unfiltered = !month && !nameFilter && !search.trim();
  const ledgerGap = data?.available && !data.truncated && unfiltered ? data.total - account.ltm : 0;

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const handleExport = async () => {
    if (!data || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const filters = [
        month ? `Month: ${formatMonthShort(month)}` : null,
        nameFilter ? `Name: ${nameFilter}` : null,
        search.trim() ? `Search: "${search.trim()}"` : null,
      ].filter(Boolean).join(' · ');
      const title = `${account.accountCode ? `${account.accountCode} ` : ''}${account.accountName}`;
      const sheetRows: Array<Array<string | number>> = [
        [title],
        [`Transactions ${data.window.start} through ${data.window.end}${filters ? ` (${filters})` : ''}`],
        [],
      ];
      if (view === 'names') {
        sheetRows.push(['Name', 'Transactions', 'Amount']);
        for (const g of groups) sheetRows.push([g.name, g.count, Math.round(g.total * 100) / 100]);
      } else {
        sheetRows.push(['Date', 'Type', 'No.', 'Name', 'Memo', 'Amount']);
        for (const t of rows) sheetRows.push([t.date, t.type, t.num, t.name, t.memo, Math.round(t.amount * 100) / 100]);
      }
      const xlsxModule = await import('xlsx');
      const XLSX = xlsxModule.default ?? xlsxModule;
      const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
      const headerRow = 3;
      const amountCol = sheetRows[headerRow].length - 1;
      sheet['!cols'] = view === 'names'
        ? [{ wch: 40 }, { wch: 14 }, { wch: 14 }]
        : [{ wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 32 }, { wch: 40 }, { wch: 14 }];
      sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headerRow, c: 0 }, e: { r: sheetRows.length - 1, c: amountCol } }) };
      for (let r = headerRow + 1; r < sheetRows.length; r += 1) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c: amountCol })];
        if (cell && typeof cell.v === 'number') cell.z = '#,##0.00;(#,##0.00)';
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, view === 'names' ? 'By name' : 'Transactions');
      const safeName = title.replace(/[<>:"/\\|?*]+/g, '-').trim() || 'Account';
      XLSX.writeFile(workbook, `${safeName}_${view === 'names' ? 'By_Name' : 'Transactions'}_${data.window.end}.xlsx`);
    } catch (e: unknown) {
      setExportError(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const chip = (label: string, onClear: () => void) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '13px', fontWeight: 600, padding: '1px 6px', borderRadius: '8px', background: '#e0e7ff', color: '#3730a3' }}>
      {label}
      <button type="button" onClick={onClear} title="Clear filter" style={{ border: 'none', background: 'transparent', color: '#3730a3', cursor: 'pointer', padding: 0, fontSize: '13px' }}>
        ×
      </button>
    </span>
  );

  const header: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: '62px 92px minmax(0, 1fr) 90px',
    gap: '6px',
    alignItems: 'baseline',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: 0 }}>
      {monthly.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '44px' }}>
            {monthly.map((m) => {
              const active = month === m.month;
              return (
                <button
                  key={m.month}
                  type="button"
                  onClick={() => {
                    setMonth(active ? null : m.month);
                    setLimit(PAGE_SIZE);
                  }}
                  title={`${formatMonthShort(m.month)}: ${fmtMoney(m.value)}${active ? ' (click to show all months)' : ' (click to filter)'}`}
                  style={{
                    flex: 1,
                    height: `${Math.max(3, (Math.abs(m.value) / maxAbs) * 42)}px`,
                    padding: 0,
                    border: active ? '2px solid #1e40af' : 'none',
                    borderRadius: '2px',
                    background: m.value < 0 ? '#ef4444' : month && !active ? '#a7f3d0' : '#10b981',
                    cursor: 'pointer',
                  }}
                />
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: '3px', marginTop: '2px' }}>
            {monthly.map((m) => (
              <span key={m.month} style={{ flex: 1, textAlign: 'center', fontSize: '13px', color: month === m.month ? '#1e40af' : '#94a3b8', fontWeight: month === m.month ? 700 : 400 }}>
                {formatMonthShort(m.month).slice(0, 3)}
              </span>
            ))}
          </div>
        </div>
      )}

      {!entry ? (
        <div style={{ fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Loading transactions…</div>
      ) : entry.error ? (
        <div style={{ fontSize: '13px', color: '#b91c1c' }}>
          Couldn&apos;t load transactions: {entry.error}{' '}
          <button type="button" onClick={onRetry} style={{ fontSize: '13px', border: '1px solid #fecaca', borderRadius: '4px', background: 'white', cursor: 'pointer' }}>
            Retry
          </button>
        </div>
      ) : !data?.available ? (
        <div style={{ fontSize: '13px', color: '#64748b', background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '6px', padding: '10px' }}>
          {data?.reason || 'No transaction detail is available for this account.'}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: '4px', overflow: 'hidden' }}>
              {(['list', 'names'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  style={{ padding: '3px 8px', fontSize: '13px', fontWeight: 600, border: 'none', background: view === v ? '#1f70c1' : 'white', color: view === v ? 'white' : '#334155', cursor: 'pointer' }}
                >
                  {v === 'list' ? 'Transactions' : 'By name'}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setLimit(PAGE_SIZE);
              }}
              placeholder="Search type, number, name, memo…"
              style={{ flex: 1, minWidth: '140px', padding: '4px 8px', fontSize: '13px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
            />
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting || (view === 'names' ? groups.length === 0 : rows.length === 0)}
              title={view === 'names' ? 'Download the name totals shown' : 'Download the transactions shown, with current filters'}
              style={{ padding: '3px 8px', border: '1px solid #94a3b8', borderRadius: '4px', background: 'white', color: '#334155', fontSize: '13px', fontWeight: 700, cursor: exporting ? 'wait' : 'pointer' }}
            >
              {exporting ? 'Exporting…' : 'Export to Excel'}
            </button>
          </div>
          {exportError && <div style={{ fontSize: '13px', color: '#b91c1c' }}>{exportError}</div>}
          {(month || nameFilter) && (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {month && chip(formatMonthShort(month), () => setMonth(null))}
              {nameFilter && chip(nameFilter, () => setNameFilter(null))}
            </div>
          )}

          <div style={{ flex: 1, minHeight: '160px', overflowY: 'auto', border: '1px solid #f1f5f9', borderRadius: '6px' }}>
            {view === 'names' ? (
              groups.length === 0 ? (
                <div style={{ padding: '10px', fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>No transactions match.</div>
              ) : (
                groups.map((g) => (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => {
                      setNameFilter(g.name);
                      setView('list');
                      setLimit(PAGE_SIZE);
                    }}
                    title="Show these transactions"
                    style={{
                      width: '100%',
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) 48px 90px',
                      gap: '6px',
                      padding: '5px 8px',
                      border: 'none',
                      borderBottom: '1px dashed #f1f5f9',
                      background: 'transparent',
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontSize: '14px',
                      color: '#1e293b',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name}</span>
                    <span style={{ textAlign: 'right', color: '#64748b', fontSize: '13px' }}>{g.count}</span>
                    <span style={{ textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: g.total < 0 ? '#dc2626' : '#0f172a' }}>{fmtMoney(g.total)}</span>
                  </button>
                ))
              )
            ) : (
              <>
                <div
                  style={{
                    ...header,
                    position: 'sticky',
                    top: 0,
                    background: '#f1f5f9',
                    padding: '4px 8px',
                    fontSize: '13px',
                    fontWeight: 700,
                    color: '#64748b',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  <button type="button" onClick={() => toggleSort('date')} style={{ all: 'unset', cursor: 'pointer' }}>
                    Date{sortArrow('date')}
                  </button>
                  <span>Type / No.</span>
                  <span>Name / Memo</span>
                  <button type="button" onClick={() => toggleSort('amount')} style={{ all: 'unset', cursor: 'pointer', textAlign: 'right' }}>
                    Amount{sortArrow('amount')}
                  </button>
                </div>
                {rows.length === 0 ? (
                  <div style={{ padding: '10px', fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>No transactions match.</div>
                ) : (
                  rows.slice(0, limit).map((t, i) => (
                    <div key={`${t.date}-${i}`} style={{ ...header, padding: '4px 8px', borderBottom: '1px dashed #f1f5f9', fontSize: '13px', color: '#334155' }}>
                      <span style={{ fontFamily: 'monospace', color: '#475569' }}>{formatTxnDate(t.date)}</span>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.type || '—'}</span>
                        {t.num && <span style={{ display: 'block', fontSize: '13px', color: '#94a3b8', fontFamily: 'monospace' }}>#{t.num}</span>}
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#0f172a' }} title={t.name}>
                          {t.name || <span style={{ color: '#94a3b8' }}>{NO_NAME}</span>}
                        </span>
                        {t.memo && (
                          <span style={{ display: 'block', fontSize: '13px', color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.memo}>
                            {t.memo}
                          </span>
                        )}
                      </span>
                      <span style={{ textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: t.amount < 0 ? '#dc2626' : '#0f172a' }}>{fmtMoney(t.amount)}</span>
                    </div>
                  ))
                )}
                {rows.length > limit && (
                  <button
                    type="button"
                    onClick={() => setLimit(limit + PAGE_SIZE)}
                    style={{ width: '100%', padding: '6px', fontSize: '13px', fontWeight: 600, border: 'none', background: '#f8fafc', color: '#1f70c1', cursor: 'pointer' }}
                  >
                    Show {Math.min(PAGE_SIZE, rows.length - limit)} more of {rows.length - limit} remaining
                  </button>
                )}
              </>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#475569' }}>
            <span>
              {view === 'names' ? `${groups.length} names · ` : ''}
              {view === 'names' ? scoped.length : rows.length} transaction{(view === 'names' ? scoped.length : rows.length) === 1 ? '' : 's'}
              {data.truncated && ' (latest 5,000 shown)'}
            </span>
            <strong style={{ fontFamily: 'monospace', color: '#0f172a' }}>
              {fmtMoney(view === 'names' ? scoped.reduce((s, t) => s + t.amount, 0) : rowsTotal)}
            </strong>
          </div>
          {Math.abs(ledgerGap) >= 1 && (
            <div style={{ fontSize: '13px', color: '#b45309' }}>
              Ledger detail totals {fmtMoney(data.total)}, which differs from the account&apos;s LTM of {fmtMoney(account.ltm)} by {fmtMoney(Math.abs(ledgerGap))}.
            </div>
          )}
        </>
      )}
    </div>
  );
};
