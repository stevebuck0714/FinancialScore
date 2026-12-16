'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  SDE_BUCKETS,
  SDE_BUCKET_LABELS,
  SDE_BUCKET_SHORT_LABELS,
  SDE_LINE_ITEMS,
  type SdeBucket as CatalogSdeBucket,
} from '@/lib/sde/adjustment-line-items';
import { formatMoney } from '@/lib/format/currency';
import { formatMonthShort } from '@/lib/date-utils';
import { DEFAULT_BASE_CURRENCY } from '@/lib/constants/currencies';
import { useCompanyMoneyFormatter } from '@/app/hooks/useCompanyMoneyFormatter';
import {
  buildQoeAdjustmentSummary,
  type QoeSummaryAccountInput,
  type QoeSummaryManualInputs,
} from '@/lib/sde/qoe-adjustment-summary';
import QoeAdjustmentSummary from './QoeAdjustmentSummary';

// -----------------------------------------------------------------------------
// Types — kept in sync with /api/sde/ebitda-adjustments and
// /api/sde/ebitda-adjustments/save
// -----------------------------------------------------------------------------

export type SdeBucket = CatalogSdeBucket;

export type AdjustmentAccount = {
  mappingId: string;
  accountId: string | null;
  accountCode: string | null;
  accountName: string;
  targetField: string;
  ltm: number;
  monthly: Array<{ month: string; value: number }>;
  ownerPercent: number;
  ownerAmount: number;
  ownerMode?: OwnerAdjustmentMode;
  ownerFixedAmount?: number | null;
  note?: string | null;
  lineItem?: string | null;
};

export type OwnerAdjustmentMode = 'PERCENT' | 'AMOUNT';
type OwnerModeEdit = { mode: OwnerAdjustmentMode; amount: number | null };

type LineItemDetail = {
  key: string;
  label: string;
  accounts: AdjustmentAccount[];
  ltmTotal: number;
  ownerAmountTotal: number;
};

type BucketDetail = {
  bucket: SdeBucket;
  label: string;
  accounts: AdjustmentAccount[];
  ltmTotal: number;
  ownerAmountTotal: number;
  lineItems?: LineItemDetail[];
};

type AccountCategory = 'Revenue' | 'Expense' | 'Asset' | 'Liability' | 'Equity' | 'Other';

export type AccountListEntry = {
  mappingId: string;
  accountId: string | null;
  accountCode: string | null;
  accountName: string;
  targetField: string;
  category: AccountCategory;
  ltm: number;
  sdeAdjustmentBucket: SdeBucket | null;
  sdeAdjustmentLineItem: string | null;
  history?: number[];
  ltmMonthly?: number[];
};

type EbitdaAdjustmentsApiResponse = {
  companyId: string;
  companyName: string | null;
  accountingSystem: string;
  asOfMonth: string;
  ltmWindow: { start: string; end: string; months: string[] };
  sourceUsed: string;
  buckets: BucketDetail[];
  allAccounts?: AccountListEntry[];
  historyMonths?: string[];
};

const ACCOUNT_EXPORT_MONTHS = 24;

async function exportAccountsToExcel(companyId: string, asOfMonth: string): Promise<void> {
  const params = new URLSearchParams({ companyId, asOfMonth, history: String(ACCOUNT_EXPORT_MONTHS) });
  const res = await fetch(`/api/sde/ebitda-adjustments?${params.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as EbitdaAdjustmentsApiResponse;
  const historyMonths = data.historyMonths ?? [];
  const ltmStart = Math.max(0, historyMonths.length - 12);
  const accounts = (data.allAccounts ?? []).filter((a) => a.category === 'Revenue' || a.category === 'Expense');
  const header = ['Category', 'Account code', 'Account name', 'Mapped to', 'EBITDA adjustment', ...historyMonths.map((m) => formatMonthShort(m)), 'LTM total', `${ACCOUNT_EXPORT_MONTHS}-month total`];
  const rows: Array<Array<string | number>> = [
    [data.companyName || 'Company'],
    [`Accounts — ${ACCOUNT_EXPORT_MONTHS} months (${historyMonths[0] ?? ''} through ${historyMonths[historyMonths.length - 1] ?? ''})`],
    [],
    header,
  ];
  const roundCents = (v: number) => Math.round(v * 100) / 100;
  for (const category of ['Revenue', 'Expense'] as const) {
    for (const a of accounts.filter((x) => x.category === category)) {
      const raw = a.history ?? historyMonths.map(() => 0);
      // Match the rail, which shows each account's magnitude (revenue credits come through negative).
      const sign = raw.reduce((s, v) => s + v, 0) < 0 ? -1 : 1;
      const values = raw.map((v) => roundCents(v * sign));
      const bucket = a.sdeAdjustmentBucket;
      const lineItem = bucket && a.sdeAdjustmentLineItem
        ? SDE_LINE_ITEMS[bucket].find((li) => li.key === a.sdeAdjustmentLineItem)?.label
        : null;
      rows.push([
        category === 'Revenue' ? 'Income' : 'Expense',
        a.accountCode || '',
        a.accountName,
        a.targetField || '',
        bucket ? `${SDE_BUCKET_SHORT_LABELS[bucket]}${lineItem ? ` — ${lineItem}` : ''}` : '',
        ...values,
        roundCents(values.slice(ltmStart).reduce((s, v) => s + v, 0)),
        roundCents(values.reduce((s, v) => s + v, 0)),
      ]);
    }
  }
  const xlsxModule = await import('xlsx');
  const XLSX = xlsxModule.default ?? xlsxModule;
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [{ wch: 10 }, { wch: 14 }, { wch: 40 }, { wch: 22 }, { wch: 28 }, ...header.slice(5).map(() => ({ wch: 13 }))];
  const headerRow = 3;
  sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: headerRow, c: 0 }, e: { r: rows.length - 1, c: header.length - 1 } }) };
  for (let r = headerRow + 1; r < rows.length; r += 1) {
    for (let c = 5; c < header.length; c += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === 'number') cell.z = '#,##0.00;(#,##0.00)';
    }
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Accounts');
  const safeName = (data.companyName || 'Company').replace(/[<>:"/\\|?*]+/g, '-').trim() || 'Company';
  XLSX.writeFile(workbook, `${safeName}_Accounts_${ACCOUNT_EXPORT_MONTHS}_Months_${historyMonths[historyMonths.length - 1] ?? asOfMonth}.xlsx`);
}

export type LiveTotals = {
  ownerComp: number;
  personal: number;
  nonRecurring: number;
  oneTimeRevenue: number;
  qoeAdjustmentsNet: number;
};

/**
 * Per-line-item assignment totals, keyed by bucket → lineItem key → sum of
 * (LTM × ownerPercent/100) across all accounts effectively assigned to that
 * (bucket, lineItem). Buckets without assignments have an empty inner record.
 */
export type LineItemAssignmentTotals = Partial<Record<SdeBucket, Record<string, number>>>;

// -----------------------------------------------------------------------------
// Formatters
// -----------------------------------------------------------------------------

let activeMoneyCurrency = DEFAULT_BASE_CURRENCY;
let activeMoneyLocale: string | null = null;

export const fmtMoney = (n: number): string => {
  const v = Number(n) || 0;
  return formatMoney(v, { currency: activeMoneyCurrency, locale: activeMoneyLocale, decimals: 0 });
};

// -----------------------------------------------------------------------------
// Context
// -----------------------------------------------------------------------------

type ContextValue = {
  api: EbitdaAdjustmentsApiResponse | null;
  loading: boolean;
  error: string | null;
  saving: boolean;
  saveMessage: string | null;
  ownerPctEdits: Record<string, number>;
  ownerModeEdits: Record<string, OwnerModeEdit>;
  noteEdits: Record<string, string>;
  bucketEdits: Record<string, SdeBucket | null>;
  lineItemEdits: Record<string, string | null>;
  expandedRows: Set<string>;
  unassignedMappings: Array<{
    id: string;
    accountName: string;
    accountCode: string | null;
    accountId: string | null;
    targetField: string;
  }> | null;
  assignPickerOpen: SdeBucket | null;
  liveTotals: LiveTotals;
  lineItemTotals: LineItemAssignmentTotals;
  /** Convenience: total LTM × pct for a given (bucket, lineItem). Returns 0 if none. */
  lineItemTotal: (bucket: SdeBucket, lineItem: string) => number;
  dirtyCount: number;
  handleChangePct: (mappingId: string, pct: number) => void;
  /** Fixed dollar entry; stored as an amount so it holds when the LTM total changes. */
  handleChangeAmount: (mappingId: string, amount: number, ltm: number) => void;
  handleChangeNote: (mappingId: string, note: string) => void;
  /** Effective entry method for a mapping (edits override server state). */
  effectiveOwnerMode: (mappingId: string, serverMode: OwnerAdjustmentMode | undefined) => OwnerAdjustmentMode;
  handleToggleExpand: (mappingId: string) => void;
  handleUnassign: (mappingId: string) => void;
  handleAssign: (mappingId: string, bucket: SdeBucket, lineItem?: string | null) => void;
  /** Effective bucket for a mapping (edits override server state). null = unassigned. */
  effectiveBucket: (mappingId: string, serverBucket: SdeBucket | null) => SdeBucket | null;
  /** Effective line item for a mapping (edits override server state). null = no line item. */
  effectiveLineItem: (mappingId: string, serverLineItem: string | null) => string | null;
  setAssignPickerOpen: (b: SdeBucket | null) => void;
  refreshUnassignedMappings: () => Promise<void>;
  handleSave: () => Promise<boolean>;
  /** Account open in the transaction detail panel. */
  selectedMappingId: string | null;
  setSelectedMappingId: (mappingId: string | null) => void;
  accountSearch: string;
  setAccountSearch: (search: string) => void;
  /** Income and expense accounts in the order the account list shows them, after search. */
  railAccounts: AccountListEntry[];
  /** Account just assigned; its line item is highlighted briefly. */
  flashMappingId: string | null;
  /** True when this account has edits that have not been saved. */
  isMappingDirty: (mappingId: string) => boolean;
  /** Same save as the page's Save Changes button: account edits, then valuation settings. */
  savePage: () => Promise<boolean>;
  pageSaveStatus: PageSaveStatus;
};

export type PageSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const Ctx = createContext<ContextValue | null>(null);

const useEbitdaCtx = (): ContextValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error('EbitdaAdjustments components must be wrapped in <EbitdaAdjustmentsProvider>');
  return v;
};

export { useEbitdaCtx };

// -----------------------------------------------------------------------------
// Provider
// -----------------------------------------------------------------------------

async function fetchEbitdaAdjustments(companyId: string): Promise<EbitdaAdjustmentsApiResponse> {
  const res = await fetch(`/api/sde/ebitda-adjustments?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as EbitdaAdjustmentsApiResponse;
}

export const EbitdaAdjustmentsProvider: React.FC<{
  companyId: string | null | undefined;
  onLiveTotalsChange?: (totals: LiveTotals) => void;
  /**
   * Notified whenever per-(bucket, lineItem) assignment sums change. Lets a
   * parent feed assignment-driven values into its own SDE math without
   * duplicating the aggregation logic.
   */
  onLineItemTotalsChange?: (totals: LineItemAssignmentTotals) => void;
  /** Persists the page's valuation settings; runs after account edits save. */
  onSaveSettings?: () => void;
  saveStatus?: PageSaveStatus;
  children: React.ReactNode;
}> = ({ companyId, onLiveTotalsChange, onLineItemTotalsChange, onSaveSettings, saveStatus = 'idle', children }) => {
  const money = useCompanyMoneyFormatter(companyId);
  useEffect(() => {
    activeMoneyCurrency = money.currency;
    activeMoneyLocale = money.locale;
  }, [money.currency, money.locale]);
  const [api, setApi] = useState<EbitdaAdjustmentsApiResponse | null>(null);
  const [loading, setLoading] = useState(() => Boolean(companyId));
  const [error, setError] = useState<string | null>(null);
  const [ownerPctEdits, setOwnerPctEdits] = useState<Record<string, number>>({});
  const [ownerModeEdits, setOwnerModeEdits] = useState<Record<string, OwnerModeEdit>>({});
  const [noteEdits, setNoteEdits] = useState<Record<string, string>>({});
  const [bucketEdits, setBucketEdits] = useState<Record<string, SdeBucket | null>>({});
  const [lineItemEdits, setLineItemEdits] = useState<Record<string, string | null>>({});
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [unassignedMappings, setUnassignedMappings] = useState<ContextValue['unassignedMappings']>(null);
  const [assignPickerOpen, setAssignPickerOpen] = useState<SdeBucket | null>(null);
  const [selectedMappingId, setSelectedMappingId] = useState<string | null>(null);
  const [accountSearch, setAccountSearch] = useState('');
  const [flash, setFlash] = useState<{ mappingId: string; seq: number } | null>(null);

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(timer);
  }, [flash]);

  const applyApi = useCallback((json: EbitdaAdjustmentsApiResponse) => {
    setApi(json);
    setOwnerPctEdits({});
    setOwnerModeEdits({});
    setNoteEdits({});
    setBucketEdits({});
    setLineItemEdits({});
  }, []);

  const refreshApi = useCallback(async () => {
    if (!companyId) return;
    setLoading(true);
    setError(null);
    try {
      applyApi(await fetchEbitdaAdjustments(companyId));
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, [companyId, applyApi]);

  const refreshUnassignedMappings = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await fetch(`/api/account-mappings?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      const all: Array<any> = Array.isArray(json?.mappings) ? json.mappings : [];
      const assignedIds = new Set<string>();
      for (const b of api?.buckets || []) for (const a of b.accounts) assignedIds.add(a.mappingId);
      const unassigned = all
        .filter((m) => m && !assignedIds.has(m.id) && !(bucketEdits[m.id] && bucketEdits[m.id] !== null))
        .filter((m) => {
          const target = String(m.targetField || '').toLowerCase().trim();
          return target !== '' && target !== 'unmapped' && target !== 'ignored';
        })
        .map((m) => ({
          id: m.id,
          accountName: m.accountName || m.name || '',
          accountCode: m.accountCode || null,
          accountId: m.accountId || null,
          targetField: m.targetField || '',
        }));
      setUnassignedMappings(unassigned);
    } catch {
      // silent
    }
  }, [companyId, api, bucketEdits]);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    fetchEbitdaAdjustments(companyId)
      .then((json) => {
        if (cancelled) return;
        setError(null);
        applyApi(json);
      })
      .catch((e: any) => {
        if (!cancelled) setError(String(e?.message || e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId, applyApi]);

  const handleChangePct = useCallback((mappingId: string, pct: number) => {
    setOwnerPctEdits((prev) => ({ ...prev, [mappingId]: pct }));
    setOwnerModeEdits((prev) => ({ ...prev, [mappingId]: { mode: 'PERCENT', amount: null } }));
  }, []);

  const handleChangeAmount = useCallback((mappingId: string, amount: number, ltm: number) => {
    const capped = Math.max(0, Math.min(amount, ltm));
    setOwnerPctEdits((prev) => ({ ...prev, [mappingId]: ltm > 0 ? (capped / ltm) * 100 : 0 }));
    setOwnerModeEdits((prev) => ({ ...prev, [mappingId]: { mode: 'AMOUNT', amount: capped } }));
  }, []);

  const handleChangeNote = useCallback((mappingId: string, note: string) => {
    setNoteEdits((prev) => ({ ...prev, [mappingId]: note }));
  }, []);

  const effectiveOwnerMode = useCallback(
    (mappingId: string, serverMode: OwnerAdjustmentMode | undefined): OwnerAdjustmentMode =>
      ownerModeEdits[mappingId]?.mode ?? serverMode ?? 'PERCENT',
    [ownerModeEdits],
  );

  const handleToggleExpand = useCallback((mappingId: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(mappingId)) next.delete(mappingId);
      else next.add(mappingId);
      return next;
    });
  }, []);

  const handleUnassign = useCallback((mappingId: string) => {
    setBucketEdits((prev) => ({ ...prev, [mappingId]: null }));
    setLineItemEdits((prev) => ({ ...prev, [mappingId]: null }));
  }, []);

  const handleAssign = useCallback(
    (mappingId: string, bucket: SdeBucket, lineItem: string | null = null) => {
      setBucketEdits((prev) => ({ ...prev, [mappingId]: bucket }));
      setLineItemEdits((prev) => ({ ...prev, [mappingId]: lineItem }));
      setAssignPickerOpen(null);
      setFlash((prev) => ({ mappingId, seq: (prev?.seq ?? 0) + 1 }));
    },
    [],
  );

  const railAccounts = useMemo(
    () => filterRailAccounts(api?.allAccounts ?? [], accountSearch),
    [api, accountSearch],
  );

  const effectiveBucket = useCallback(
    (mappingId: string, serverBucket: SdeBucket | null): SdeBucket | null => {
      if (Object.prototype.hasOwnProperty.call(bucketEdits, mappingId)) {
        return bucketEdits[mappingId] ?? null;
      }
      return serverBucket;
    },
    [bucketEdits],
  );

  const effectiveLineItem = useCallback(
    (mappingId: string, serverLineItem: string | null): string | null => {
      if (Object.prototype.hasOwnProperty.call(lineItemEdits, mappingId)) {
        return lineItemEdits[mappingId] ?? null;
      }
      return serverLineItem;
    },
    [lineItemEdits],
  );

  const dirtyCount = useMemo(() => {
    let n = 0;
    if (api) {
      for (const b of api.buckets) {
        for (const a of b.accounts) {
          if (ownerPctEdits[a.mappingId] !== undefined && ownerPctEdits[a.mappingId] !== a.ownerPercent) n += 1;
          else if (ownerModeEdits[a.mappingId] && ownerModeEdits[a.mappingId].mode !== (a.ownerMode ?? 'PERCENT')) n += 1;
          if (noteEdits[a.mappingId] !== undefined && noteEdits[a.mappingId].trim() !== (a.note ?? '')) n += 1;
          if (bucketEdits[a.mappingId] !== undefined && bucketEdits[a.mappingId] !== b.bucket) n += 1;
          if (
            lineItemEdits[a.mappingId] !== undefined &&
            lineItemEdits[a.mappingId] !== (a.lineItem ?? null)
          )
            n += 1;
        }
      }
    }
    for (const id of Object.keys(bucketEdits)) {
      const wasAssignedHere = api?.buckets.some((b) => b.accounts.some((a) => a.mappingId === id));
      if (!wasAssignedHere && bucketEdits[id]) n += 1;
    }
    return n;
  }, [api, ownerPctEdits, ownerModeEdits, noteEdits, bucketEdits, lineItemEdits]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!companyId) return false;
    setSaving(true);
    setSaveMessage(null);
    try {
      type Item = {
        mappingId: string;
        ownerPercent: number;
        sdeAdjustmentBucket?: SdeBucket | null;
        sdeAdjustmentLineItem?: string | null;
        ownerAdjustmentMode?: OwnerAdjustmentMode;
        ownerAdjustmentAmount?: number | null;
        sdeAdjustmentNote?: string | null;
      };
      const applyModeAndNote = (item: Item, id: string) => {
        const modeEdit = ownerModeEdits[id];
        if (modeEdit) {
          item.ownerAdjustmentMode = modeEdit.mode;
          item.ownerAdjustmentAmount = modeEdit.mode === 'AMOUNT' ? modeEdit.amount : null;
        }
        if (noteEdits[id] !== undefined) item.sdeAdjustmentNote = noteEdits[id].trim() || null;
      };
      const items: Item[] = [];
      const seen = new Set<string>();
      if (api) {
        for (const b of api.buckets) {
          for (const a of b.accounts) {
            const editedPct = ownerPctEdits[a.mappingId];
            const editedBucket = bucketEdits[a.mappingId];
            const editedLineItem = lineItemEdits[a.mappingId];
            if (
              editedPct !== undefined ||
              editedBucket !== undefined ||
              editedLineItem !== undefined ||
              ownerModeEdits[a.mappingId] !== undefined ||
              noteEdits[a.mappingId] !== undefined
            ) {
              const item: Item = {
                mappingId: a.mappingId,
                ownerPercent: editedPct !== undefined ? editedPct : a.ownerPercent,
              };
              if (editedBucket !== undefined) item.sdeAdjustmentBucket = editedBucket;
              if (editedLineItem !== undefined) item.sdeAdjustmentLineItem = editedLineItem;
              applyModeAndNote(item, a.mappingId);
              items.push(item);
              seen.add(a.mappingId);
            }
          }
        }
      }
      for (const [id, bucket] of Object.entries(bucketEdits)) {
        if (seen.has(id)) continue;
        if (!bucket) continue;
        const item: Item = {
          mappingId: id,
          ownerPercent: ownerPctEdits[id] ?? 0,
          sdeAdjustmentBucket: bucket,
        };
        if (Object.prototype.hasOwnProperty.call(lineItemEdits, id)) {
          item.sdeAdjustmentLineItem = lineItemEdits[id];
        }
        applyModeAndNote(item, id);
        items.push(item);
      }
      const res = await fetch('/api/sde/ebitda-adjustments/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, items }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
      setSaveMessage(`Saved (${body.updated || 0} updated, ${body.skipped || 0} skipped)`);
      await refreshApi();
      return true;
    } catch (e: any) {
      setSaveMessage(`Save failed: ${String(e?.message || e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [companyId, api, ownerPctEdits, ownerModeEdits, noteEdits, bucketEdits, lineItemEdits, refreshApi]);

  const isMappingDirty = useCallback(
    (mappingId: string) =>
      [bucketEdits, lineItemEdits, ownerPctEdits, ownerModeEdits, noteEdits].some((edits) =>
        Object.prototype.hasOwnProperty.call(edits, mappingId),
      ),
    [bucketEdits, lineItemEdits, ownerPctEdits, ownerModeEdits, noteEdits],
  );

  useEffect(() => {
    if (dirtyCount === 0) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirtyCount]);

  const savePage = useCallback(async () => {
    if (dirtyCount > 0 && !(await handleSave())) return false;
    onSaveSettings?.();
    return true;
  }, [dirtyCount, handleSave, onSaveSettings]);

  const bucketByKey = useMemo(() => {
    const map = new Map<SdeBucket, BucketDetail>();
    for (const b of api?.buckets || []) map.set(b.bucket, b);
    return map;
  }, [api]);

  const liveTotals = useMemo<LiveTotals>(() => {
    const sum = (bucket: SdeBucket): number => {
      const detail = bucketByKey.get(bucket);
      if (!detail) return 0;
      return detail.accounts.reduce((s, a) => {
        const pct = ownerPctEdits[a.mappingId] ?? a.ownerPercent;
        return s + (a.ltm * pct) / 100;
      }, 0);
    };
    const ownerComp = sum('OWNER_COMP');
    const personal = sum('PERSONAL');
    const nonRecurring = sum('NON_RECURRING');
    const oneTimeRevenue = sum('ONE_TIME_REVENUE');
    return {
      ownerComp,
      personal,
      nonRecurring,
      oneTimeRevenue,
      qoeAdjustmentsNet: ownerComp + personal + nonRecurring - oneTimeRevenue,
    };
  }, [bucketByKey, ownerPctEdits]);

  /**
   * Per-(bucket, lineItem) assignment sums.
   *
   * We walk every account in api.allAccounts (so accounts moved by pending
   * edits are counted in their NEW bucket, not the saved one), resolve the
   * effective bucket/lineItem, then accumulate (LTM × ownerPct / 100).
   *
   * Note: AccountListEntry (allAccounts) intentionally omits ownerPercent —
   * that field only lives on AccountDetail inside api.buckets[].accounts. We
   * build a (mappingId → serverOwnerPercent) lookup from api.buckets so saved
   * percentages survive the union, and unsaved accounts fall back to their
   * pending edit (ownerPctEdits) or 0.
   */
  const lineItemTotals = useMemo<LineItemAssignmentTotals>(() => {
    const totals: LineItemAssignmentTotals = {};
    const serverOwnerPct = new Map<string, number>();
    for (const b of api?.buckets || []) {
      for (const a of b.accounts) {
        serverOwnerPct.set(a.mappingId, Number(a.ownerPercent) || 0);
      }
    }
    const all = api?.allAccounts || [];
    for (const a of all) {
      const effBucket = Object.prototype.hasOwnProperty.call(bucketEdits, a.mappingId)
        ? bucketEdits[a.mappingId]
        : (a.sdeAdjustmentBucket as SdeBucket | null | undefined) ?? null;
      if (!effBucket) continue;
      const effLine = Object.prototype.hasOwnProperty.call(lineItemEdits, a.mappingId)
        ? lineItemEdits[a.mappingId]
        : a.sdeAdjustmentLineItem ?? null;
      if (!effLine) continue;
      const pct =
        ownerPctEdits[a.mappingId] ?? serverOwnerPct.get(a.mappingId) ?? 0;
      const contrib = ((Number(a.ltm) || 0) * (Number(pct) || 0)) / 100;
      const inner = totals[effBucket] || (totals[effBucket] = {});
      inner[effLine] = (inner[effLine] || 0) + contrib;
    }
    return totals;
  }, [api, bucketEdits, lineItemEdits, ownerPctEdits]);

  const lineItemTotal = useCallback(
    (bucket: SdeBucket, lineItem: string): number => {
      return lineItemTotals[bucket]?.[lineItem] ?? 0;
    },
    [lineItemTotals],
  );

  useEffect(() => {
    onLiveTotalsChange?.(liveTotals);
  }, [liveTotals, onLiveTotalsChange]);

  useEffect(() => {
    onLineItemTotalsChange?.(lineItemTotals);
  }, [lineItemTotals, onLineItemTotalsChange]);

  const value = useMemo<ContextValue>(
    () => ({
      api,
      loading,
      error,
      saving,
      saveMessage,
      ownerPctEdits,
      ownerModeEdits,
      noteEdits,
      bucketEdits,
      lineItemEdits,
      expandedRows,
      unassignedMappings,
      assignPickerOpen,
      liveTotals,
      lineItemTotals,
      lineItemTotal,
      dirtyCount,
      handleChangePct,
      handleChangeAmount,
      handleChangeNote,
      effectiveOwnerMode,
      handleToggleExpand,
      handleUnassign,
      handleAssign,
      effectiveBucket,
      effectiveLineItem,
      setAssignPickerOpen,
      refreshUnassignedMappings,
      handleSave,
      selectedMappingId,
      setSelectedMappingId,
      accountSearch,
      setAccountSearch,
      railAccounts,
      flashMappingId: flash?.mappingId ?? null,
      isMappingDirty,
      savePage,
      pageSaveStatus: saveStatus,
    }),
    [
      api,
      loading,
      error,
      saving,
      saveMessage,
      ownerPctEdits,
      ownerModeEdits,
      noteEdits,
      bucketEdits,
      lineItemEdits,
      expandedRows,
      unassignedMappings,
      assignPickerOpen,
      liveTotals,
      lineItemTotals,
      lineItemTotal,
      dirtyCount,
      handleChangePct,
      handleChangeAmount,
      handleChangeNote,
      effectiveOwnerMode,
      handleToggleExpand,
      handleUnassign,
      handleAssign,
      effectiveBucket,
      effectiveLineItem,
      refreshUnassignedMappings,
      handleSave,
      selectedMappingId,
      accountSearch,
      railAccounts,
      flash,
      isMappingDirty,
      savePage,
      saveStatus,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

// -----------------------------------------------------------------------------
// Subcomponents
// -----------------------------------------------------------------------------

const MonthlyDrilldown: React.FC<{ months: Array<{ month: string; value: number }> }> = ({ months }) => {
  const values = months.map((m) => m.value);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const range = max - min || 1;
  const total = values.reduce((s, v) => s + v, 0);
  const avg = values.length > 0 ? total / values.length : 0;

  return (
    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
        <span style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          12-Month Detail
        </span>
        <span style={{ fontSize: '11px', color: '#64748b' }}>
          Avg <strong style={{ color: '#0f172a' }}>{fmtMoney(avg)}</strong>
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '32px', marginBottom: '6px' }}>
        {months.map((m) => {
          const h = range > 0 ? Math.max(2, ((m.value - min) / range) * 30) : 2;
          return (
            <div
              key={m.month}
              title={`${m.month}: ${fmtMoney(m.value)}`}
              style={{
                flex: 1,
                height: `${h}px`,
                background: m.value >= 0 ? '#10b981' : '#ef4444',
                borderRadius: '1px',
                opacity: 0.85,
              }}
            />
          );
        })}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '2px', fontSize: '11px' }}>
        {months.map((m) => (
          <div key={m.month} style={{ textAlign: 'center', color: '#475569' }}>
            <div style={{ fontWeight: 700, color: '#0f172a' }}>{m.month.slice(5)}</div>
            <div style={{ fontFamily: 'monospace' }}>{fmtMoney(m.value)}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

const BUCKET_LABELS: Record<SdeBucket, { title: string; subtitle?: string }> = {
  OWNER_COMP: { title: '1. Owner Compensation Adjustment', subtitle: 'Replace owner pay with market salary.' },
  PERSONAL: { title: '2. Personal / Discretionary Expenses' },
  NON_RECURRING: { title: '3. Non-Recurring Expenses', subtitle: 'One-time items.' },
  ONE_TIME_REVENUE: { title: '4. One-Time Revenue', subtitle: 'Remove revenue that will not repeat.' },
};

// -----------------------------------------------------------------------------
// Single bucket card — drop into any grid slot
// -----------------------------------------------------------------------------

export const EbitdaBucketCard: React.FC<{ bucket: SdeBucket }> = ({ bucket }) => {
  const ctx = useEbitdaCtx();
  const detail = (ctx.api?.buckets || []).find((b) => b.bucket === bucket) || null;
  const accounts = detail?.accounts || [];
  const liveLtmTotal = accounts.reduce((s, a) => s + a.ltm, 0);
  const liveOwnerTotal = accounts.reduce((s, a) => {
    const pct = ctx.ownerPctEdits[a.mappingId] ?? a.ownerPercent;
    return s + (a.ltm * pct) / 100;
  }, 0);
  const { title, subtitle } = BUCKET_LABELS[bucket];

  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px', display: 'flex', flexDirection: 'column' }}>
      <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: subtitle ? '2px' : '8px' }}>{title}</div>
      {subtitle && (
        <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '8px', fontStyle: 'italic' }}>{subtitle}</div>
      )}

      {ctx.loading && accounts.length === 0 ? (
        <div style={{ fontSize: '12px', color: '#94a3b8', fontStyle: 'italic', padding: '8px 0' }}>Loading…</div>
      ) : accounts.length === 0 ? (
        <div style={{ fontSize: '11px', color: '#94a3b8', fontStyle: 'italic', padding: '8px 0' }}>
          No accounts assigned. Use the Assign helper bar below.
        </div>
      ) : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 70px 50px 70px 16px',
              gap: '4px',
              fontSize: '11px',
              fontWeight: 700,
              color: '#64748b',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              padding: '4px 0',
              borderBottom: '1px solid #e2e8f0',
            }}
          >
            <span>Account</span>
            <span style={{ textAlign: 'right' }}>LTM</span>
            <span style={{ textAlign: 'right' }}>Own %</span>
            <span style={{ textAlign: 'right' }}>Calc</span>
            <span />
          </div>
          {accounts.map((a) => {
            const pct = ctx.ownerPctEdits[a.mappingId] ?? a.ownerPercent;
            const ownerAmount = (a.ltm * pct) / 100;
            const dirty = ctx.ownerPctEdits[a.mappingId] !== undefined && ctx.ownerPctEdits[a.mappingId] !== a.ownerPercent;
            const expanded = ctx.expandedRows.has(a.mappingId);
            return (
              <React.Fragment key={a.mappingId}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 70px 50px 70px 16px',
                    gap: '4px',
                    fontSize: '11px',
                    color: '#334155',
                    padding: '4px 0',
                    borderBottom: '1px dashed #f1f5f9',
                    alignItems: 'center',
                    background: dirty ? '#fefce8' : 'transparent',
                  }}
                >
                  <button
                    onClick={() => ctx.handleToggleExpand(a.mappingId)}
                    style={{
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      padding: 0,
                      color: '#1e293b',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={`${a.accountCode || a.accountId || ''} ${a.accountName} (→ ${a.targetField})`}
                  >
                    <span style={{ color: '#64748b', fontSize: '11px', marginRight: '4px' }}>{expanded ? '▾' : '▸'}</span>
                    <span style={{ color: '#94a3b8', fontFamily: 'monospace', marginRight: '4px' }}>
                      {a.accountCode || a.accountId || ''}
                    </span>
                    {a.accountName}
                  </button>
                  <span style={{ textAlign: 'right', fontFamily: 'monospace', fontSize: '11px' }}>{fmtMoney(a.ltm)}</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={pct}
                    onChange={(e) =>
                      ctx.handleChangePct(a.mappingId, Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                    }
                    style={{
                      width: '46px',
                      padding: '2px 4px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '3px',
                      fontSize: '11px',
                      textAlign: 'right',
                      fontFamily: 'monospace',
                      background: dirty ? '#fef9c3' : 'white',
                    }}
                  />
                  <span
                    style={{
                      textAlign: 'right',
                      fontFamily: 'monospace',
                      fontSize: '11px',
                      fontWeight: 700,
                      color: ownerAmount > 0 ? '#059669' : '#94a3b8',
                    }}
                  >
                    {fmtMoney(ownerAmount)}
                  </span>
                  <button
                    onClick={() => ctx.handleUnassign(a.mappingId)}
                    title="Remove from this bucket"
                    style={{
                      width: '14px',
                      height: '14px',
                      padding: 0,
                      lineHeight: '12px',
                      background: 'transparent',
                      border: '1px solid #cbd5e1',
                      borderRadius: '3px',
                      cursor: 'pointer',
                      fontSize: '11px',
                      color: '#94a3b8',
                    }}
                  >
                    ×
                  </button>
                </div>
                {expanded && (
                  <div style={{ padding: '6px 0' }}>
                    <MonthlyDrilldown months={a.monthly} />
                  </div>
                )}
              </React.Fragment>
            );
          })}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 70px 50px 70px 16px',
              gap: '4px',
              fontSize: '11px',
              fontWeight: 700,
              color: '#0f172a',
              padding: '6px 0 0 0',
              borderTop: '1px solid #cbd5e1',
              marginTop: '4px',
              alignItems: 'center',
            }}
          >
            <span>Total</span>
            <span style={{ textAlign: 'right', fontFamily: 'monospace' }}>{fmtMoney(liveLtmTotal)}</span>
            <span />
            <span style={{ textAlign: 'right', fontFamily: 'monospace', color: liveOwnerTotal > 0 ? '#059669' : '#94a3b8' }}>
              {fmtMoney(liveOwnerTotal)}
            </span>
            <span />
          </div>
        </>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// Helper bar (assign + save)
// -----------------------------------------------------------------------------

const BUCKET_ORDER: SdeBucket[] = ['OWNER_COMP', 'PERSONAL', 'NON_RECURRING', 'ONE_TIME_REVENUE'];

/**
 * Single QoE save: persists pending account assignment / % / $ edits first,
 * then runs the valuation-settings save (manual line amounts + totals).
 */
export const EbitdaSaveAllButton: React.FC<{
  status: 'idle' | 'saving' | 'saved' | 'error';
  onSaveSettings: () => void;
}> = ({ status, onSaveSettings }) => {
  const ctx = useEbitdaCtx();
  const busy = status === 'saving' || ctx.saving;
  const failed = status === 'error' || Boolean(ctx.saveMessage?.startsWith('Save failed'));
  const handleClick = async () => {
    if (ctx.dirtyCount > 0) {
      const ok = await ctx.handleSave();
      if (!ok) return;
    }
    onSaveSettings();
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      {ctx.saveMessage?.startsWith('Save failed') && (
        <span style={{ fontSize: '11px', color: '#ef4444' }}>{ctx.saveMessage}</span>
      )}
      {ctx.error && <span style={{ fontSize: '11px', color: '#ef4444' }}>API: {ctx.error}</span>}
      {!busy && ctx.dirtyCount > 0 && (
        <span style={{ fontSize: '11px', color: '#b45309' }}>{ctx.dirtyCount} unsaved account change{ctx.dirtyCount === 1 ? '' : 's'}</span>
      )}
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        style={{
          padding: '8px 14px',
          background: status === 'saved' ? '#ecfdf3' : failed ? '#fef2f2' : busy ? '#f8fafc' : '#1f70c1',
          color: status === 'saved' ? '#166534' : failed ? '#991b1b' : busy ? '#64748b' : 'white',
          border: status === 'saved' ? '1px solid #86efac' : failed ? '1px solid #fecaca' : busy ? '1px solid #cbd5e1' : '1px solid #1f70c1',
          borderRadius: '6px',
          fontSize: '13px',
          fontWeight: 600,
          cursor: busy ? 'not-allowed' : 'pointer',
          whiteSpace: 'nowrap',
          transition: 'all 0.2s ease',
        }}
      >
        {busy ? 'Saving...' : status === 'saved' ? 'Saved' : failed ? 'Retry Save' : 'Save Changes'}
      </button>
    </div>
  );
};

export const EbitdaHelperBar: React.FC = () => {
  const ctx = useEbitdaCtx();

  return (
    <div>
      <div
        style={{
          padding: '8px 10px',
          background: '#f1f5f9',
          border: '1px solid #e2e8f0',
          borderRadius: '6px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: '11px', color: '#475569' }}>
          LTM through <strong style={{ color: '#0f172a' }}>{ctx.api?.asOfMonth || '—'}</strong>{' '}
          {ctx.api?.ltmWindow && (
            <span style={{ color: '#64748b' }}>
              ({ctx.api.ltmWindow.start} → {ctx.api.ltmWindow.end})
            </span>
          )}
          <span style={{ marginLeft: '12px', color: '#64748b' }}>
            Net adjustments:{' '}
            <strong style={{ color: ctx.liveTotals.qoeAdjustmentsNet > 0 ? '#059669' : '#0f172a' }}>
              {fmtMoney(ctx.liveTotals.qoeAdjustmentsNet)}
            </strong>
          </span>
        </div>
      </div>

      <div
        style={{
          marginTop: '8px',
          padding: '8px 10px',
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '6px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: '11px', color: '#64748b' }}>
          Assign mapped accounts to a bucket. Bucket changes are queued — click <strong>Save Changes</strong> at the top of SDE Analysis to persist.
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {BUCKET_ORDER.map((b) => (
            <button
              key={b}
              onClick={() => {
                ctx.setAssignPickerOpen(ctx.assignPickerOpen === b ? null : b);
                if (ctx.assignPickerOpen !== b) ctx.refreshUnassignedMappings();
              }}
              style={{
                padding: '4px 8px',
                fontSize: '11px',
                fontWeight: 700,
                color: '#1e293b',
                background: ctx.assignPickerOpen === b ? '#dbeafe' : 'white',
                border: '1px solid #cbd5e1',
                borderRadius: '4px',
                cursor: 'pointer',
              }}
            >
              + Assign to {BUCKET_LABELS[b].title.replace(/^\d+\.\s*/, '')}
            </button>
          ))}
        </div>
      </div>

      {ctx.assignPickerOpen && (
        <div
          style={{
            marginTop: '6px',
            padding: '10px',
            background: 'white',
            border: '1px solid #cbd5e1',
            borderRadius: '6px',
            maxHeight: '260px',
            overflowY: 'auto',
          }}
        >
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
            Pick an account to add to <code>{ctx.assignPickerOpen}</code>:
          </div>
          {(ctx.unassignedMappings ?? []).length === 0 ? (
            <div style={{ fontSize: '11px', color: '#94a3b8', fontStyle: 'italic' }}>
              {ctx.unassignedMappings === null ? 'Loading…' : 'No unassigned mapped accounts available.'}
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '4px' }}>
              {(ctx.unassignedMappings ?? []).slice(0, 200).map((m) => (
                <button
                  key={m.id}
                  onClick={() => ctx.handleAssign(m.id, ctx.assignPickerOpen!)}
                  style={{
                    padding: '4px 6px',
                    fontSize: '11px',
                    color: '#1e293b',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '3px',
                    cursor: 'pointer',
                    textAlign: 'left',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={`${m.accountCode || m.accountId || ''} ${m.accountName} (→ ${m.targetField})`}
                >
                  <span style={{ color: '#64748b', fontFamily: 'monospace', marginRight: '4px' }}>
                    {m.accountCode || m.accountId || ''}
                  </span>
                  {m.accountName}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// EbitdaAccountList — full-height scrollable rail showing every mapped account
// grouped by category. Click a row to assign it to one of the four SDE
// adjustment buckets (or unassign).
// -----------------------------------------------------------------------------

const CATEGORY_ORDER = ['Revenue', 'Expense'] as const;
type AccountRailCategory = (typeof CATEGORY_ORDER)[number];

function isAccountRailCategory(category: AccountCategory): category is AccountRailCategory {
  return category === 'Revenue' || category === 'Expense';
}

function filterRailAccounts(accounts: AccountListEntry[], search: string): AccountListEntry[] {
  const q = search.trim().toLowerCase();
  const matches = (a: AccountListEntry) =>
    !q ||
    a.accountName.toLowerCase().includes(q) ||
    (a.accountCode || '').toLowerCase().includes(q) ||
    (a.accountId || '').toLowerCase().includes(q) ||
    (a.targetField || '').toLowerCase().includes(q);
  const byName = (a: AccountListEntry, b: AccountListEntry) =>
    a.accountName.localeCompare(b.accountName, undefined, { sensitivity: 'base', numeric: true });
  return CATEGORY_ORDER.flatMap((cat) =>
    accounts.filter((a) => (a.category || 'Other') === cat && matches(a)).sort(byName),
  );
}

export const BUCKET_CHIP_LABELS: Record<SdeBucket, string> = {
  OWNER_COMP: 'Owner Comp',
  PERSONAL: 'Personal',
  NON_RECURRING: 'Non-Recurring',
  ONE_TIME_REVENUE: 'One-Time Rev',
};

export const BUCKET_CHIP_COLORS: Record<SdeBucket, { bg: string; fg: string }> = {
  OWNER_COMP: { bg: '#dbeafe', fg: '#1e40af' },
  PERSONAL: { bg: '#fce7f3', fg: '#9d174d' },
  NON_RECURRING: { bg: '#fef3c7', fg: '#92400e' },
  ONE_TIME_REVENUE: { bg: '#dcfce7', fg: '#166534' },
};

export const EbitdaAccountList: React.FC = () => {
  const ctx = useEbitdaCtx();
  const [collapsed, setCollapsed] = useState<Record<AccountRailCategory, boolean>>({
    Revenue: false,
    Expense: false,
  });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const handleExport = async () => {
    if (!ctx.api?.companyId || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      await exportAccountsToExcel(ctx.api.companyId, ctx.api.asOfMonth);
    } catch (e: unknown) {
      setExportError(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const allAccounts = ctx.api?.allAccounts;
  const accounts = useMemo(() => allAccounts ?? [], [allAccounts]);
  const filtered = ctx.railAccounts;
  const selectedId = ctx.selectedMappingId;
  const listRef = useRef<HTMLDivElement | null>(null);

  const grouped = useMemo(() => {
    const map = new Map<AccountRailCategory, AccountListEntry[]>();
    for (const c of CATEGORY_ORDER) map.set(c, []);
    for (const a of filtered) {
      const cat = (a.category || 'Other') as AccountCategory;
      if (!isAccountRailCategory(cat)) continue;
      map.get(cat)!.push(a);
    }
    return map;
  }, [filtered]);

  const selectedCategory = selectedId ? accounts.find((a) => a.mappingId === selectedId)?.category ?? null : null;

  // Keep the selected row visible when it changes from the detail panel's previous/next controls.
  useEffect(() => {
    if (!selectedId) return;
    const frame = requestAnimationFrame(() => {
      listRef.current
        ?.querySelector(`[data-mapping-id="${CSS.escape(selectedId)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  const totals = useMemo(() => {
    const out: Record<AccountRailCategory, { count: number; total: number }> = {
      Revenue: { count: 0, total: 0 },
      Expense: { count: 0, total: 0 },
    };
    for (const [cat, list] of grouped.entries()) {
      out[cat] = {
        count: list.length,
        total: list.reduce((s, a) => s + a.ltm, 0),
      };
    }
    return out;
  }, [grouped]);

  const toggleCategory = (c: AccountRailCategory) => setCollapsed((prev) => ({ ...prev, [c]: !prev[c] }));

  return (
    <div
      style={{
        border: '1px solid #e2e8f0',
        borderRadius: '8px',
        padding: '10px',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        height: '100%',
        boxSizing: 'border-box',
        background: 'white',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px' }}>
        <div style={{ fontSize: '15px', fontWeight: 700, color: '#334155' }}>Accounts (LTM)</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div style={{ fontSize: '13px', color: '#64748b' }}>{accounts.length} mapped</div>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || !ctx.api?.companyId || accounts.length === 0}
            title={`Download every income and expense account with ${ACCOUNT_EXPORT_MONTHS} months of activity`}
            style={{
              padding: '3px 8px',
              border: '1px solid #94a3b8',
              borderRadius: '4px',
              background: 'white',
              color: '#334155',
              fontSize: '13px',
              fontWeight: 700,
              cursor: exporting ? 'wait' : 'pointer',
            }}
          >
            {exporting ? 'Exporting…' : 'Export to Excel'}
          </button>
        </div>
      </div>
      {exportError && <div style={{ fontSize: '13px', color: '#b91c1c', marginBottom: '6px' }}>{exportError}</div>}
      <div style={{ fontSize: '13px', color: '#64748b', marginBottom: '8px' }}>
        Click an account to see its transactions and assign it to an adjustment. Edits queue until you click Save Changes.
      </div>
      <input
        type="text"
        value={ctx.accountSearch}
        onChange={(e) => ctx.setAccountSearch(e.target.value)}
        placeholder="Search account name, code, or target field…"
        style={{
          width: '100%',
          padding: '5px 8px',
          fontSize: '13px',
          border: '1px solid #cbd5e1',
          borderRadius: '4px',
          marginBottom: '8px',
          boxSizing: 'border-box',
        }}
      />

      <div
        ref={listRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          border: '1px solid #f1f5f9',
          borderRadius: '6px',
          background: '#fafbfc',
        }}
      >
        {ctx.loading && accounts.length === 0 ? (
          <div style={{ padding: '12px', fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Loading…</div>
        ) : accounts.length === 0 ? (
          <div style={{ padding: '12px', fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>
            No mapped accounts found for this company.
          </div>
        ) : (
          CATEGORY_ORDER.map((cat) => {
            const list = grouped.get(cat) ?? [];
            if (list.length === 0) return null;
            const t = totals[cat];
            const isCollapsed = collapsed[cat] && selectedCategory !== cat;
            const displayCategory = cat === 'Revenue' ? 'Income' : cat;
            return (
              <div key={cat} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <button
                  onClick={() => toggleCategory(cat)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '6px 8px',
                    background: '#f1f5f9',
                    border: 'none',
                    borderBottom: '1px solid #e2e8f0',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                    <span style={{ color: '#64748b', marginRight: '4px' }}>{isCollapsed ? '▸' : '▾'}</span>
                    {displayCategory} <span style={{ color: '#64748b', fontWeight: 500 }}>({t.count})</span>
                  </span>
                  <span style={{ fontSize: '13px', fontFamily: 'monospace', color: '#475569', fontWeight: 700 }}>
                    {fmtMoney(t.total)}
                  </span>
                </button>
                {!isCollapsed && (
                  <div>
                    {list.map((a) => {
                      const eff = ctx.effectiveBucket(a.mappingId, a.sdeAdjustmentBucket);
                      const isSelected = selectedId === a.mappingId;
                      const dirty =
                        eff !== a.sdeAdjustmentBucket &&
                        Object.prototype.hasOwnProperty.call(ctx.bucketEdits, a.mappingId);
                      return (
                        <div
                          key={a.mappingId}
                          data-mapping-id={a.mappingId}
                          style={{
                            padding: '5px 8px 5px 5px',
                            borderBottom: '1px dashed #f1f5f9',
                            borderLeft: `3px solid ${isSelected ? '#2563eb' : 'transparent'}`,
                            background: isSelected ? '#eff6ff' : dirty ? '#fefce8' : 'transparent',
                          }}
                        >
                          <button
                            onClick={() => ctx.setSelectedMappingId(isSelected ? null : a.mappingId)}
                            aria-pressed={isSelected}
                            style={{
                              width: '100%',
                              display: 'grid',
                              gridTemplateColumns: '1fr auto',
                              gap: '4px',
                              alignItems: 'baseline',
                              padding: 0,
                              background: 'transparent',
                              border: 'none',
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                            title={`${a.accountName} (→ ${a.targetField})`}
                          >
                            <span
                              style={{
                                fontSize: '15px',
                                color: '#1e293b',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <span style={{ color: '#94a3b8', fontFamily: 'monospace', marginRight: '4px', fontSize: '14px' }}>
                                {a.accountCode || a.accountId || ''}
                              </span>
                              {a.accountName}
                            </span>
                            <span style={{ fontSize: '15px', fontFamily: 'monospace', fontWeight: 700, color: '#0f172a' }}>
                              {fmtMoney(a.ltm)}
                            </span>
                          </button>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '2px' }}>
                            <span style={{ fontSize: '14px', color: '#64748b' }}>{a.targetField}</span>
                            {eff && (
                              <span
                                style={{
                                  fontSize: '13px',
                                  fontWeight: 700,
                                  padding: '1px 6px',
                                  borderRadius: '8px',
                                  background: BUCKET_CHIP_COLORS[eff].bg,
                                  color: BUCKET_CHIP_COLORS[eff].fg,
                                }}
                              >
                                → {BUCKET_CHIP_LABELS[eff]}
                                {(() => {
                                  const li = ctx.effectiveLineItem(a.mappingId, a.sdeAdjustmentLineItem);
                                  if (!li) return null;
                                  const item = SDE_LINE_ITEMS[eff].find((x) => x.key === li);
                                  return item ? ` · ${item.label}` : null;
                                })()}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

/** Bucket → line item buttons for one account; picking one queues the assignment. */
export const EbitdaAssignmentPicker: React.FC<{ account: AccountListEntry; onPicked?: () => void }> = ({ account, onPicked }) => {
  const ctx = useEbitdaCtx();
  const eff = ctx.effectiveBucket(account.mappingId, account.sdeAdjustmentBucket);
  const effLine = ctx.effectiveLineItem(account.mappingId, account.sdeAdjustmentLineItem);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
      {SDE_BUCKETS.map((b) => (
        <div key={b} style={{ borderLeft: `3px solid ${BUCKET_CHIP_COLORS[b].bg}`, paddingLeft: '5px' }}>
          <div
            style={{
              fontSize: '11px',
              fontWeight: 700,
              color: BUCKET_CHIP_COLORS[b].fg,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              marginBottom: '2px',
            }}
          >
            {SDE_BUCKET_SHORT_LABELS[b]}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            {SDE_LINE_ITEMS[b].map((li) => {
              const isCurrent = eff === b && effLine === li.key;
              return (
                <button
                  key={li.key}
                  onClick={() => {
                    ctx.handleAssign(account.mappingId, b, li.key);
                    onPicked?.();
                  }}
                  disabled={isCurrent}
                  title={`${SDE_BUCKET_SHORT_LABELS[b]} → ${li.label}`}
                  style={{
                    padding: '2px 5px',
                    fontSize: '11px',
                    fontWeight: 600,
                    color: isCurrent ? '#94a3b8' : BUCKET_CHIP_COLORS[b].fg,
                    background: isCurrent ? '#f1f5f9' : BUCKET_CHIP_COLORS[b].bg,
                    border: '1px solid #e2e8f0',
                    borderRadius: '2px',
                    cursor: isCurrent ? 'not-allowed' : 'pointer',
                    textAlign: 'left',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {isCurrent ? '✓ ' : '+ '}{li.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};

// -----------------------------------------------------------------------------
// EbitdaLineItemTotal — read-only display of the assignment-driven LTM × pct
// total for a specific (bucket, lineItem). Lets a parent show an
// "auto-derived" value next to the line-item label without knowing the
// internal aggregation logic.
// -----------------------------------------------------------------------------

export const EbitdaLineItemTotal: React.FC<{
  bucket: SdeBucket;
  lineItem: string;
  /** Optional formatter (defaults to whole-dollar with commas). */
  format?: (n: number) => string;
  style?: React.CSSProperties;
  /** When true, returns null if the total is zero. Defaults to false. */
  hideIfZero?: boolean;
}> = ({ bucket, lineItem, format, style, hideIfZero }) => {
  const ctx = useEbitdaCtx();
  const value = ctx.lineItemTotal(bucket, lineItem);
  if (hideIfZero && !value) return null;
  const fmt = format || fmtMoney;
  return <span style={style}>{fmt(value)}</span>;
};

// -----------------------------------------------------------------------------
// EbitdaLineItemAccounts — small inline list of accounts assigned to a
// specific (bucket, lineItem). Designed to render directly inside the
// existing line-item rows on the SDE Valuation > EBITDA Adjustments tab.
// -----------------------------------------------------------------------------

type LineAccount = {
  mappingId: string;
  accountCode: string | null;
  accountId: string | null;
  accountName: string;
  ltm: number;
  ownerPercent: number;
  ownerMode: OwnerAdjustmentMode;
  note: string | null;
};

/** Accounts effectively on a (bucket, lineItem), saved or moved there by pending edits. */
function collectLineAccounts(ctx: ContextValue, bucket: SdeBucket, lineItem: string): LineAccount[] {
  const detail = (ctx.api?.buckets || []).find((b) => b.bucket === bucket);
  const allAccounts = detail?.accounts || [];

  // An account belongs to this (bucket, lineItem) if its EFFECTIVE bucket and
  // line item match — i.e., either it's already saved that way or there's a
  // pending edit putting it here.
  const localAccounts = allAccounts.filter((a) => {
    const effBucket = ctx.effectiveBucket(a.mappingId, bucket);
    const effLine = ctx.effectiveLineItem(a.mappingId, a.lineItem ?? null);
    return effBucket === bucket && effLine === lineItem;
  });

  // Plus any accounts that aren't currently in this bucket on the server
  // but have a pending edit moving them here. These come from api.allAccounts
  // (since they may be in a different bucket on the server side).
  const movedHere = (ctx.api?.allAccounts || []).filter((a) => {
    const wasHere = a.sdeAdjustmentBucket === bucket && a.sdeAdjustmentLineItem === lineItem;
    if (wasHere) return false; // already counted above
    const effBucket = ctx.effectiveBucket(a.mappingId, a.sdeAdjustmentBucket);
    const effLine = ctx.effectiveLineItem(a.mappingId, a.sdeAdjustmentLineItem);
    return effBucket === bucket && effLine === lineItem;
  });

  // Merge & dedupe by mappingId
  const seen = new Set<string>();
  const accounts: LineAccount[] = [];
  for (const a of localAccounts) {
    if (seen.has(a.mappingId)) continue;
    seen.add(a.mappingId);
    accounts.push({
      mappingId: a.mappingId,
      accountCode: a.accountCode,
      accountId: a.accountId,
      accountName: a.accountName,
      ltm: a.ltm,
      ownerPercent: a.ownerPercent,
      ownerMode: a.ownerMode ?? 'PERCENT',
      note: a.note ?? null,
    });
  }
  for (const a of movedHere) {
    if (seen.has(a.mappingId)) continue;
    seen.add(a.mappingId);
    accounts.push({
      mappingId: a.mappingId,
      accountCode: a.accountCode,
      accountId: a.accountId,
      accountName: a.accountName,
      ltm: a.ltm,
      ownerPercent: 0,
      ownerMode: 'PERCENT',
      note: null,
    });
  }
  return accounts;
}

export const EbitdaLineItemAccounts: React.FC<{
  bucket: SdeBucket;
  lineItem: string;
  /** Saved/typed manual dollars on this line, shown as its own row beside the account rows. */
  manualAmount?: number;
  onClearManual?: () => void;
  /** YYYY-MM the manual entry posts to on the monthly QoE income statement. */
  manualMonth?: string;
  onChangeManualMonth?: (month: string) => void;
  /** Reason for the manual entry, shown in the adjustment summary. */
  manualNote?: string;
  onChangeManualNote?: (note: string) => void;
}> = ({ bucket, lineItem, manualAmount, onClearManual, manualMonth, onChangeManualMonth, manualNote, onChangeManualNote }) => {
  const ctx = useEbitdaCtx();
  const accounts = collectLineAccounts(ctx, bucket, lineItem);
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const flashId = ctx.flashMappingId;
  const holdsFlash = Boolean(flashId) && accounts.some((a) => a.mappingId === flashId);
  const holdsSelection = accounts.some((a) => a.mappingId === ctx.selectedMappingId);
  const showRows = expanded || holdsFlash || holdsSelection;

  useEffect(() => {
    if (!holdsFlash || !flashId) return;
    const frame = requestAnimationFrame(() => {
      containerRef.current
        ?.querySelector(`[data-mapping-id="${CSS.escape(flashId)}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [holdsFlash, flashId]);

  const hasManual = Math.abs(Number(manualAmount) || 0) >= 0.5;
  const ltmMonths = ctx.api?.ltmWindow?.months ?? [];
  if (accounts.length === 0 && !hasManual) return null;
  const accountsAdjustment = accounts.reduce(
    (s, a) => s + (a.ltm * (ctx.ownerPctEdits[a.mappingId] ?? a.ownerPercent)) / 100,
    0,
  );

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '2px 4px',
    border: '1px solid #cbd5e1',
    borderRadius: '2px',
    fontSize: '12px',
    textAlign: 'right',
    fontFamily: 'monospace',
    boxSizing: 'border-box',
  };
  const removeButtonStyle: React.CSSProperties = {
    width: '16px',
    height: '16px',
    padding: 0,
    lineHeight: '12px',
    background: 'transparent',
    border: '1px solid #cbd5e1',
    borderRadius: '2px',
    cursor: 'pointer',
    fontSize: '11px',
    color: '#94a3b8',
  };
  const rowGrid = '1fr 76px 52px 84px 18px';
  const activeModeStyle: React.CSSProperties = { borderColor: '#2563eb', boxShadow: '0 0 0 1px #2563eb inset' };
  const noteInputStyle: React.CSSProperties = {
    width: '100%',
    minHeight: '48px',
    padding: '6px 8px',
    border: '1px solid #e2e8f0',
    borderRadius: '4px',
    fontSize: '12px',
    fontFamily: 'inherit',
    lineHeight: 1.4,
    color: '#475569',
    boxSizing: 'border-box',
    resize: 'vertical',
  };

  return (
    <div
      ref={containerRef}
      style={{
        marginTop: '2px',
        marginBottom: '4px',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
      }}
    >
      {accounts.length > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(!showRows)}
          aria-expanded={showRows}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '1px 0',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            fontSize: '11px',
            color: '#64748b',
            textAlign: 'left',
          }}
        >
          <span>
            <span style={{ marginRight: '4px' }}>{showRows ? '▾' : '▸'}</span>
            {accounts.length} account{accounts.length === 1 ? '' : 's'}
          </span>
          <span style={{ fontFamily: 'monospace', color: accountsAdjustment >= 0.5 ? '#059669' : '#94a3b8' }}>
            {fmtMoney(accountsAdjustment)}
          </span>
        </button>
      )}
      {accounts.length > 0 && showRows && (
        <div style={{ display: 'grid', gridTemplateColumns: rowGrid, gap: '6px', fontSize: '11px', color: '#94a3b8', textAlign: 'right' }}>
          <span />
          <span>LTM</span>
          <span>%</span>
          <span>$</span>
          <span />
        </div>
      )}
      {hasManual && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: rowGrid,
            gap: '6px',
            fontSize: '12px',
            color: '#475569',
            alignItems: 'center',
          }}
        >
          <span style={{ gridColumn: '1 / span 3', display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
            <span style={{ fontStyle: 'italic' }}>Manual entry</span>
            {ltmMonths.length > 0 && onChangeManualMonth && (
              <select
                value={manualMonth && ltmMonths.includes(manualMonth) ? manualMonth : ltmMonths[ltmMonths.length - 1]}
                onChange={(e) => onChangeManualMonth(e.target.value)}
                title="Month this entry posts to on the monthly income statement"
                style={{ fontSize: '12px', padding: '1px 4px', border: '1px solid #cbd5e1', borderRadius: '2px', color: '#334155' }}
              >
                {ltmMonths.map((m) => (
                  <option key={m} value={m}>
                    {formatMonthShort(m)}
                  </option>
                ))}
              </select>
            )}
          </span>
          <span style={{ textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: '#0f172a' }}>
            {fmtMoney(Number(manualAmount) || 0)}
          </span>
          {onClearManual ? (
            <button onClick={onClearManual} title="Clear manual entry" style={removeButtonStyle}>
              ×
            </button>
          ) : (
            <span />
          )}
        </div>
      )}
      {hasManual && onChangeManualNote && (
        <textarea
          rows={2}
          value={manualNote ?? ''}
          onChange={(e) => onChangeManualNote(e.target.value)}
          placeholder="Reason for this adjustment (shown in the Adjustment Summary)"
          maxLength={1000}
          style={noteInputStyle}
        />
      )}
      {showRows && accounts.map((a) => {
        const pct = ctx.ownerPctEdits[a.mappingId] ?? a.ownerPercent;
        const ownerAmt = (a.ltm * pct) / 100;
        const mode = ctx.effectiveOwnerMode(a.mappingId, a.ownerMode);
        const isSelected = ctx.selectedMappingId === a.mappingId;
        const isFlashing = flashId === a.mappingId;
        return (
          <React.Fragment key={a.mappingId}>
          <div
            data-mapping-id={a.mappingId}
            style={{
              display: 'grid',
              gridTemplateColumns: rowGrid,
              gap: '6px',
              fontSize: '12px',
              color: '#475569',
              alignItems: 'center',
              borderRadius: '3px',
              background: isFlashing ? '#fef08a' : isSelected ? '#eff6ff' : 'transparent',
              boxShadow: isSelected ? 'inset 3px 0 0 #2563eb' : 'none',
              transition: 'background 0.6s ease',
            }}
          >
            <span
              role="button"
              tabIndex={0}
              onClick={() => ctx.setSelectedMappingId(a.mappingId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  ctx.setSelectedMappingId(a.mappingId);
                }
              }}
              title={`Show transactions for ${a.accountCode || a.accountId || ''} ${a.accountName}`}
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                paddingLeft: isSelected ? '5px' : 0,
              }}
            >
              <span style={{ color: '#94a3b8', fontFamily: 'monospace', marginRight: '3px' }}>
                {a.accountCode || a.accountId || ''}
              </span>
              {a.accountName}
            </span>
            <span style={{ textAlign: 'right', fontFamily: 'monospace' }}>{fmtMoney(a.ltm)}</span>
            <input
              type="number"
              min={0}
              max={100}
              step="any"
              title={mode === 'PERCENT' ? 'Entered as a percent of LTM' : 'Percent of LTM to adjust'}
              value={Number(pct.toFixed(2))}
              onChange={(e) =>
                ctx.handleChangePct(a.mappingId, Math.max(0, Math.min(100, Number(e.target.value) || 0)))
              }
              style={{ ...inputStyle, ...(mode === 'PERCENT' && ownerAmt > 0 ? activeModeStyle : null) }}
            />
            <input
              type="number"
              min={0}
              max={Math.round(a.ltm)}
              step="any"
              title={
                mode === 'AMOUNT'
                  ? 'Entered as a fixed dollar amount; it stays the same when the LTM total changes'
                  : 'Dollar amount to adjust (up to the LTM balance)'
              }
              value={Math.round(ownerAmt)}
              onChange={(e) => ctx.handleChangeAmount(a.mappingId, Math.max(0, Number(e.target.value) || 0), a.ltm)}
              style={{
                ...inputStyle,
                fontWeight: 600,
                color: ownerAmt > 0 ? '#059669' : '#475569',
                ...(mode === 'AMOUNT' && ownerAmt > 0 ? activeModeStyle : null),
              }}
            />
            <button
              onClick={() => ctx.handleUnassign(a.mappingId)}
              title="Remove from this line"
              style={removeButtonStyle}
            >
              ×
            </button>
          </div>
          {ownerAmt >= 0.5 && (
            <textarea
              rows={2}
              value={ctx.noteEdits[a.mappingId] ?? a.note ?? ''}
              onChange={(e) => ctx.handleChangeNote(a.mappingId, e.target.value)}
              placeholder="Reason for this adjustment (shown in the Adjustment Summary)"
              maxLength={1000}
              style={noteInputStyle}
            />
          )}
          </React.Fragment>
        );
      })}
    </div>
  );
};

// -----------------------------------------------------------------------------
// EbitdaAdjustmentSummary — live Adjustment Summary for the Quality of
// Earnings page, reflecting unsaved edits.
// -----------------------------------------------------------------------------

export const EbitdaAdjustmentSummary: React.FC<{
  /** Effective line totals the page uses for each (bucket, lineItem). */
  lineValues: Partial<Record<SdeBucket, Record<string, number>>>;
  manualInputs: QoeSummaryManualInputs;
}> = ({ lineValues, manualInputs }) => {
  const ctx = useEbitdaCtx();
  const accountsByLine: Partial<Record<SdeBucket, Record<string, QoeSummaryAccountInput[]>>> = {};
  for (const bucket of SDE_BUCKETS) {
    for (const item of SDE_LINE_ITEMS[bucket]) {
      const accounts = collectLineAccounts(ctx, bucket, item.key).map((a) => {
        const pct = ctx.ownerPctEdits[a.mappingId] ?? a.ownerPercent;
        return {
          mappingId: a.mappingId,
          accountCode: a.accountCode || a.accountId,
          accountName: a.accountName,
          ltm: a.ltm,
          ownerAmount: (a.ltm * pct) / 100,
          ownerPercent: pct,
          ownerMode: ctx.effectiveOwnerMode(a.mappingId, a.ownerMode),
          note: (ctx.noteEdits[a.mappingId] ?? a.note ?? '').trim() || null,
        };
      });
      if (accounts.length > 0) (accountsByLine[bucket] ||= {})[item.key] = accounts;
    }
  }
  const buckets = buildQoeAdjustmentSummary({ accountsByLine, lineValues, manualInputs });
  return <QoeAdjustmentSummary buckets={buckets} fmt={fmtMoney} />;
};
