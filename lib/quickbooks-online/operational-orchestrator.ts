import { after } from 'next/server';
import prisma from '@/lib/prisma';
import { AdapterFactory } from '@/lib/accounting-adapters/adapter-factory';
import {
  QBO_BACKFILL_YEARS,
  QBO_ROLLING_OPERATIONAL_DAYS,
  asRecord,
  readQboOperationalBackfill,
  readQboOperationalPendingLoad,
  type QboOperationalBackfillState,
} from '@/lib/quickbooks-online/qbo-operational-metadata';
import { deleteQuickBooksOperationalDataInRange } from '@/lib/quickbooks-online/delete-operational-range';
import { QBO_DAILY_FINANCIALS_SOURCE_PLATFORM } from '@/lib/quickbooks-online/general-ledger-sync';
import { QuickBooksAdapter } from '@/lib/accounting-adapters/quickbooks-adapter';
import type { AccountingAdapter } from '@/lib/accounting-adapters/types';
import { addEstCalendarDays, formatEstDate } from '@/lib/time/eastern';

async function syncDailyFinancialsFromGL(
  adapter: AccountingAdapter,
  companyId: string,
  startYmd: string,
  endYmd: string
): Promise<string | null> {
  if (!(adapter instanceof QuickBooksAdapter)) return null;
  try {
    const result = await adapter.syncDailyFinancialsFromGeneralLedger(startYmd, endYmd);
    console.log('[QBO daily financials] GL rebuild complete', { companyId, ...result });
    return null;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[QBO daily financials] GL rebuild failed', { companyId, startYmd, endYmd, message });
    return `Daily financials (GL) sync failed: ${message}`;
  }
}

export type QboOperationalOrchestratorResult =
  | {
      kind: 'rolling_complete';
      recordsCreated: number;
      errors: string[];
      moduleCounts?: {
        cash: number;
        arAging: number;
        apAging: number;
        customers: number;
        products: number;
        inventory: number;
      };
    }
  | { kind: 'backfill_started' }
  | { kind: 'backfill_in_progress'; backfill: QboOperationalBackfillState }
  | { kind: 'idle' };

function normalizeDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addMonths(ymd: string, add: number): string {
  const base = new Date(`${ymd.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(base.getTime())) return ymd;
  base.setUTCMonth(base.getUTCMonth() + add);
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth() + 1;
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

function lastDayOfMonthUtc(ymd: string): Date {
  const [y, m] = ymd.split('-').map((v) => Number.parseInt(v, 10));
  return new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
}

function backfillAsOfDate(monthStart: string): Date {
  const monthEnd = lastDayOfMonthUtc(monthStart);
  const today = new Date(`${formatEstDate()}T23:59:59.999Z`);
  return monthEnd > today ? today : monthEnd;
}

function computeBackfillMonthBounds(metadata: unknown): { startMonth: string; endMonth: string } {
  const root = asRecord(metadata);
  const settings =
    root.quickbooksOnlineSettings && typeof root.quickbooksOnlineSettings === 'object' && !Array.isArray(root.quickbooksOnlineSettings)
      ? asRecord(root.quickbooksOnlineSettings)
      : {};
  const initialRaw = typeof settings.initialSyncStartDate === 'string' ? settings.initialSyncStartDate.trim() : '';
  const anchor = normalizeDay(new Date());
  const msPerYear = 365.25 * 24 * 60 * 60 * 1000;
  let start = new Date(anchor.getTime() - QBO_BACKFILL_YEARS * msPerYear);
  if (/^\d{4}-\d{2}-\d{2}$/.test(initialRaw)) {
    const parsed = new Date(`${initialRaw}T00:00:00`);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > start.getTime()) {
      start = parsed;
    }
  }
  const startMonth = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
  const endMonth = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-01`;
  return { startMonth, endMonth };
}

/**
 * First month (YYYY-MM-01) with any activity in the company's latest synced
 * monthly financials. Months before it have no QuickBooks history to backfill.
 */
async function firstQuickBooksActivityMonth(companyId: string): Promise<string | null> {
  const record = await prisma.financialRecord.findFirst({
    where: { companyId },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (!record) return null;
  const first = await prisma.monthlyFinancial.findFirst({
    where: {
      financialRecordId: record.id,
      OR: [
        { revenue: { not: 0 } },
        { expense: { not: 0 } },
        { cogsTotal: { not: 0 } },
        { totalAssets: { not: 0 } },
      ],
    },
    orderBy: { monthDate: 'asc' },
    select: { monthDate: true },
  });
  return first ? `${first.monthDate.toISOString().slice(0, 7)}-01` : null;
}

async function mergeConnectionMetadata(
  connectionId: string,
  patch: Record<string, unknown>
): Promise<void> {
  const row = await prisma.accountingConnection.findUnique({
    where: { id: connectionId },
    select: { connectionMetadata: true },
  });
  const existing =
    row?.connectionMetadata && typeof row.connectionMetadata === 'object' && !Array.isArray(row.connectionMetadata)
      ? (row.connectionMetadata as Record<string, unknown>)
      : {};
  await prisma.accountingConnection.update({
    where: { id: connectionId },
    data: {
      connectionMetadata: {
        ...existing,
        ...patch,
      } as any,
    },
  });
}

/**
 * Client-facing + manual sync entry: rolling 90 by default; first eligible sync kicks off 3y backfill (async worker).
 */
export async function orchestrateQuickBooksOnlineOperationalSync(companyId: string): Promise<QboOperationalOrchestratorResult> {
  const connection = await prisma.accountingConnection.findUnique({
    where: {
      companyId_platform: {
        companyId,
        platform: 'QUICKBOOKS',
      },
    },
    select: {
      id: true,
      companyId: true,
      status: true,
      accessToken: true,
      connectionMetadata: true,
    },
  });

  if (!connection?.accessToken) {
    return { kind: 'idle' };
  }

  const metadata = connection.connectionMetadata;
  const pending = readQboOperationalPendingLoad(metadata);
  const backfill = readQboOperationalBackfill(metadata);

  if (backfill?.status === 'running') {
    return { kind: 'backfill_in_progress', backfill };
  }

  // Daily Financials needs GL history, so a connection that has never
  // backfilled starts the 3-year load on its next sync.
  if (pending === 'backfill_3y_pending' || !backfill) {
    const bounds = computeBackfillMonthBounds(metadata);
    const firstActivityMonth = await firstQuickBooksActivityMonth(companyId);
    const startMonth = firstActivityMonth && firstActivityMonth > bounds.startMonth ? firstActivityMonth : bounds.startMonth;
    const endMonth = bounds.endMonth;
    const now = new Date().toISOString();
    await mergeConnectionMetadata(connection.id, {
      qboOperationalPendingLoad: null,
      qboOperationalBackfill: {
        status: 'running',
        cursorMonth: startMonth,
        endMonth,
        startedAt: now,
        updatedAt: now,
        error: undefined,
      },
    });

    try {
      after(triggerBackfillWorker);
    } catch {
      void triggerBackfillWorker();
    }

    return { kind: 'backfill_started' };
  }

  const anchor = normalizeDay(new Date());
  const windowStart = new Date(anchor);
  windowStart.setDate(windowStart.getDate() - (QBO_ROLLING_OPERATIONAL_DAYS - 1));

  await deleteQuickBooksOperationalDataInRange(companyId, windowStart, anchor);

  const adapter = await AdapterFactory.createFromConnection(connection.id, {
    connectionMetadataMerge: {
      qboOperationalWindowOverride: {
        start: windowStart.toISOString(),
        end: anchor.toISOString(),
      },
    },
  });

  const result = await adapter.syncAll('daily');

  const glEndYmd = formatEstDate();
  const glError = await syncDailyFinancialsFromGL(
    adapter,
    companyId,
    addEstCalendarDays(glEndYmd, -(QBO_ROLLING_OPERATIONAL_DAYS - 1)),
    glEndYmd
  );

  return {
    kind: 'rolling_complete',
    recordsCreated: result.recordsCreated,
    errors: [...(result.errors || []), ...(glError ? [glError] : [])],
    moduleCounts: result.moduleCounts,
  };
}

const BACKFILL_LEASE_KEY = 'qboOperationalBackfillLeaseUntil';

/**
 * Lets one backfill worker run at a time, so a cron tick that lands while a
 * kicked-off worker is still looping does not process the same month twice.
 */
export async function claimQuickBooksBackfillLease(leaseMs: number): Promise<string | null> {
  const candidates = await prisma.accountingConnection.findMany({
    where: { platform: 'QUICKBOOKS', status: 'ACTIVE' },
    select: { id: true, connectionMetadata: true },
  });
  const running = candidates.find((c) => readQboOperationalBackfill(c.connectionMetadata)?.status === 'running');
  if (!running) return null;
  const leaseUntil = Date.parse(String(asRecord(running.connectionMetadata)[BACKFILL_LEASE_KEY] || ''));
  if (Number.isFinite(leaseUntil) && leaseUntil > Date.now()) return null;
  await mergeConnectionMetadata(running.id, { [BACKFILL_LEASE_KEY]: new Date(Date.now() + leaseMs).toISOString() });
  return running.id;
}

export async function releaseQuickBooksBackfillLease(connectionId: string): Promise<void> {
  await mergeConnectionMetadata(connectionId, { [BACKFILL_LEASE_KEY]: null });
}

export async function triggerBackfillWorker(): Promise<void> {
  const base = process.env.NEXTAUTH_URL || process.env.VERCEL_URL || '';
  if (!base || !process.env.CRON_SECRET) {
    console.warn('[QBO backfill] Skip worker trigger: NEXTAUTH_URL/VERCEL_URL or CRON_SECRET missing');
    return;
  }
  const origin = base.startsWith('http') ? base : `https://${base}`;
  const url = `${origin.replace(/\/$/, '')}/api/cron/process-qbo-operational-backfill`;
  try {
    await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${process.env.CRON_SECRET}`,
      },
    });
  } catch (error) {
    console.error('[QBO backfill] Worker trigger failed:', error);
  }
}

/**
 * Processes one calendar month of a running backfill. Invoked from cron or after kickoff.
 */
export async function processQuickBooksOperationalBackfillStep(): Promise<{
  processed: boolean;
  companyId?: string;
  done?: boolean;
  error?: string;
}> {
  const candidates = await prisma.accountingConnection.findMany({
    where: {
      platform: 'QUICKBOOKS',
      status: 'ACTIVE',
    },
    select: {
      id: true,
      companyId: true,
      connectionMetadata: true,
    },
  });

  const running = candidates.find((c) => readQboOperationalBackfill(c.connectionMetadata)?.status === 'running');

  if (!running) {
    return { processed: false };
  }

  const backfill = readQboOperationalBackfill(running.connectionMetadata);
  if (!backfill || backfill.status !== 'running' || !backfill.cursorMonth || !backfill.endMonth) {
    return { processed: false };
  }

  let cursor = backfill.cursorMonth;
  const endMonth = backfill.endMonth;

  const firstActivityMonth = await firstQuickBooksActivityMonth(running.companyId);
  if (firstActivityMonth && cursor < firstActivityMonth) {
    await prisma.dailyFinancialSnapshot.deleteMany({
      where: {
        companyId: running.companyId,
        sourcePlatform: QBO_DAILY_FINANCIALS_SOURCE_PLATFORM,
        snapshotDate: { lt: new Date(`${firstActivityMonth}T00:00:00Z`) },
      },
    });
    cursor = firstActivityMonth;
  }

  if (new Date(`${cursor}T00:00:00Z`).getTime() > new Date(`${endMonth}T00:00:00Z`).getTime()) {
    const now = new Date().toISOString();
    await mergeConnectionMetadata(running.id, {
      qboOperationalBackfill: {
        status: 'completed',
        cursorMonth: endMonth,
        endMonth,
        startedAt: backfill.startedAt,
        updatedAt: now,
        completedAt: now,
        error: null,
      },
    });
    return { processed: true, companyId: running.companyId, done: true };
  }

  // Never create a future-dated snapshot for the current month. QBO cannot
  // report an aging position beyond today's EST business date.
  const monthEnd = backfillAsOfDate(cursor);
  const monthStart = new Date(`${cursor.slice(0, 10)}T00:00:00Z`);

  try {
    // A prior implementation used the calendar month-end for the current
    // month, which could persist future AR/AP aging snapshots. Remove those
    // impossible dates before saving the corrected as-of position.
    const calendarMonthEnd = lastDayOfMonthUtc(cursor);
    if (monthEnd < calendarMonthEnd) {
      await prisma.$transaction([
        prisma.aRAgingSnapshot.deleteMany({
          where: {
            companyId: running.companyId,
            frequency: 'daily',
            snapshotDate: { gt: monthEnd, lte: calendarMonthEnd },
          },
        }),
        prisma.aPAgingSnapshot.deleteMany({
          where: {
            companyId: running.companyId,
            frequency: 'daily',
            snapshotDate: { gt: monthEnd, lte: calendarMonthEnd },
          },
        }),
      ]);
    }
    await deleteQuickBooksOperationalDataInRange(running.companyId, monthStart, monthEnd);

    const adapter = await AdapterFactory.createFromConnection(running.id, {
      connectionMetadataMerge: {
        qboOperationalWindowOverride: {
          start: monthStart.toISOString(),
          end: monthEnd.toISOString(),
        },
      },
    });

    const result = await adapter.syncAll('daily');
    // A GL failure is logged but does not stall the operational backfill.
    await syncDailyFinancialsFromGL(adapter, running.companyId, cursor.slice(0, 10), monthEnd.toISOString().slice(0, 10));
    const now = new Date().toISOString();

    if (!result.success) {
      await mergeConnectionMetadata(running.id, {
        qboOperationalBackfill: {
          ...backfill,
          status: 'failed',
          updatedAt: now,
          error: (result.errors || []).join(' | ').slice(0, 900),
        },
      });
      return {
        processed: true,
        companyId: running.companyId,
        error: (result.errors || []).join(' | '),
      };
    }

    const nextMonth = addMonths(cursor, 1);

    const finished = new Date(`${nextMonth}T00:00:00Z`).getTime() > new Date(`${endMonth}T00:00:00Z`).getTime();

    if (finished) {
      await mergeConnectionMetadata(running.id, {
        qboOperationalBackfill: {
          status: 'completed',
          cursorMonth: endMonth,
          endMonth,
          startedAt: backfill.startedAt,
          updatedAt: now,
          completedAt: now,
          error: null,
        },
      });
    } else {
      await mergeConnectionMetadata(running.id, {
        qboOperationalBackfill: {
          status: 'running',
          cursorMonth: nextMonth,
          endMonth,
          startedAt: backfill.startedAt,
          updatedAt: now,
          error: null,
        },
      });
    }

    return {
      processed: true,
      companyId: running.companyId,
      done: finished,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await mergeConnectionMetadata(running.id, {
      qboOperationalBackfill: {
        ...backfill,
        status: 'failed',
        updatedAt: new Date().toISOString(),
        error: message.slice(0, 900),
      },
    });
    return { processed: true, companyId: running.companyId, error: message };
  }
}
