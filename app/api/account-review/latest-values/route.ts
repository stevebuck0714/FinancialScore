import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { withPrismaReconnectRetry } from '@/lib/prisma-retry';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { readLatestDerivedApiCache, writeDerivedApiCache } from '@/lib/derived-api-cache';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const LATEST_VALUES_CACHE_TTL_MS = 60 * 1000;
const LAST_GOOD_VALUES_NAMESPACE = 'account-review-latest-values';
const LAST_GOOD_VALUES_TTL_SECONDS = 90 * 24 * 60 * 60;
const latestValuesResponseCache = new Map<string, { cachedAt: number; payload: Record<string, unknown> }>();

function normalizeNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value ?? '').replace(/,/g, '').replace(/\(([^)]+)\)/, '-$1').trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function readAny(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (key in record) return record[key];
  }
  const lower = new Map<string, unknown>();
  for (const [k, v] of Object.entries(record)) lower.set(k.toLowerCase(), v);
  for (const key of keys) {
    const value = lower.get(key.toLowerCase());
    if (value !== undefined) return value;
  }
  return undefined;
}

function toYearMonth(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const compact = raw.match(/^(\d{4})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}`;
  const csiCompactWithTime = raw.match(/^(\d{4})(\d{2})(\d{2})[ T]/);
  if (csiCompactWithTime) return `${csiCompactWithTime[1]}-${csiCompactWithTime[2]}`;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}`;
}

function resolveMonthEndUtc(targetMonth: string | null): Date | null {
  if (!targetMonth) return null;
  const match = targetMonth.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  return new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
}

function resolveMonthStartUtc(targetMonth: string | null): Date | null {
  if (!targetMonth) return null;
  const match = targetMonth.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  return new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
}

// Group B = "QuickBooks pattern": no per-account GLTransactionFact rows are
// written for these systems, so the only trustworthy per-account number is
// what landed in MonthlyFinancial via 1:1 AccountMapping.targetField.
// Everything else (Infor, Sage Intacct, Vista Cloud, NetSuite, Acumatica,
// Odoo, Dynamics 365) is treated as Group A: GLTransactionFact +
// BalanceSheetAccountAnchor based.
const GROUP_B_ACCOUNTING_SYSTEMS = new Set([
  'QUICKBOOKS',
  'QUICKBOOKS_DESKTOP',
  'QUICKBOOKS_ENTERPRISE',
  'XERO',
  'SAGE',
]);

const BS_TARGET_FIELDS = new Set([
  'cash',
  'escrowaccounts',
  'ar',
  'retainagereceivables',
  'contractassets',
  'inventory',
  'otherca',
  'fixedassets',
  'constructionequipment',
  'officeequipment',
  'shopequipment',
  'investments',
  'rightofuseleases',
  'otherassets',
  'totalassets',
  'ap',
  'loc',
  'contractliabilities',
  'othercl',
  'tcl',
  'ltd',
  'totalliab',
  'ownerscapital',
  'ownersdraw',
  'commonstock',
  'preferredstock',
  'retainedearnings',
  'additionalpaidincapital',
  'treasurystock',
  'totalequity',
  'totallande',
]);

function normalizeTargetField(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function asObjectPayload(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function qbdReportColValue(record: Record<string, unknown>, colID: string): string {
  const colData = Array.isArray(record.colData)
    ? record.colData.filter((col): col is Record<string, unknown> => Boolean(col && typeof col === 'object' && !Array.isArray(col)))
    : [];
  const column = colData.find((col) => String(col.colID || '').trim() === colID);
  return String(column?.value ?? '').trim();
}

function qbdLookupKey(value: unknown): string {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function qbdAccountLookupKeys(value: unknown): string[] {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const keys = new Set<string>();
  const add = (candidate: unknown) => {
    const key = qbdLookupKey(candidate);
    if (key) keys.add(key);
  };
  add(raw);
  const leadingCode = raw.match(/^\s*([0-9][0-9.\-]*)\s+(.+)$/);
  if (leadingCode) {
    add(leadingCode[1]);
    add(leadingCode[2]);
  }
  const parenthesizedCode = raw.match(/^(.+?)\s+\(([0-9][0-9.\-]*)\)\s*$/);
  if (parenthesizedCode) {
    add(parenthesizedCode[1]);
    add(parenthesizedCode[2]);
  }
  const colonParts = raw.split(':').map((part) => part.trim()).filter(Boolean);
  if (colonParts.length > 1) add(colonParts[colonParts.length - 1]);
  return Array.from(keys);
}

function qbdReportColValueByTitle(
  record: Record<string, unknown>,
  titleCandidates: string[],
  fallbackColIDs: string[] = [],
): string {
  const normalizeTitle = (value: unknown) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const candidates = new Set(titleCandidates.map(normalizeTitle).filter(Boolean));
  const colData = Array.isArray(record.colData)
    ? record.colData.filter((col): col is Record<string, unknown> => Boolean(col && typeof col === 'object' && !Array.isArray(col)))
    : [];
  const titledColumn = colData.find((col) => candidates.has(normalizeTitle(col.colTitle)));
  if (titledColumn) return String(titledColumn.value ?? '').trim();
  for (const colID of fallbackColIDs) {
    const value = qbdReportColValue(record, colID);
    if (value) return value;
  }
  return '';
}

function qbdReportAccountName(record: Record<string, unknown>): string {
  return String(record.accountName || record.rowValue || record.label || '').trim() ||
    qbdReportColValueByTitle(record, ['Account', 'Name'], ['1', '0']) ||
    qbdReportColValue(record, '1');
}

function qbdReportAmount(record: Record<string, unknown>): number {
  const colData = Array.isArray(record.colData)
    ? record.colData.filter((col): col is Record<string, unknown> => Boolean(col && typeof col === 'object' && !Array.isArray(col)))
    : [];
  const amountColumn = colData.find((col) => String(col.colID || '').trim() === '2') || colData[colData.length - 1];
  return normalizeNumber(amountColumn?.value);
}

function qbdBalanceSheetReportDateKey(records: Record<string, unknown>[]): string | null {
  for (const record of records) {
    const subtitle = String(record.reportSubtitle || '').trim();
    const match = /^As of\s+(.+)$/i.exec(subtitle);
    if (!match) continue;
    const parsed = new Date(`${match[1]} UTC`);
    if (Number.isNaN(parsed.getTime())) continue;
    return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`;
  }
  return null;
}

async function loadQbdPageRecords(companyId: string, requestName: string): Promise<Record<string, unknown>[]> {
  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ payload: unknown }>>`
      SELECT "payload"
      FROM "QuickBooksDesktopBackfillPage"
      WHERE "companyId" = ${companyId}
        AND "requestName" = ${requestName}
      ORDER BY "jobId", "pageNumber" ASC
    `,
    `account-review.latest-values.loadQbdPageRecords.${requestName}`,
  );
  return rows.flatMap((row) =>
    Array.isArray(row.payload)
      ? row.payload.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
      : [],
  );
}

function parseQbdAsOfSubtitle(subtitle: unknown): string | null {
  const match = /^As of\s+(.+)$/i.exec(String(subtitle ?? '').trim());
  if (!match) return null;
  const parsed = new Date(`${match[1]} UTC`);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`;
}

// Daily syncs store a full Balance Sheet snapshot per day, so only the rows of
// the single snapshot Account Review will use are pulled from the database.
async function loadQbdBalanceSheetSnapshotRecords(
  companyId: string,
  targetMonthEnd: Date | null,
): Promise<Record<string, unknown>[]> {
  const subtitleRows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ subtitle: string | null }>>`
      SELECT DISTINCT x->>'reportSubtitle' AS subtitle
      FROM "QuickBooksDesktopBackfillPage" p
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(p."payload") = 'array' THEN p."payload" ELSE '[]'::jsonb END
      ) x
      WHERE p."companyId" = ${companyId}
        AND p."requestName" = 'BalanceSheetStandardReportQuery'
    `,
    'account-review.latest-values.loadQbdBalanceSheetSnapshotRecords.subtitles',
  );
  let selected: { subtitle: string; dateKey: string } | null = null;
  for (const row of subtitleRows) {
    const subtitle = String(row.subtitle || '').trim();
    const dateKey = parseQbdAsOfSubtitle(subtitle);
    if (!dateKey) continue;
    if (targetMonthEnd && new Date(`${dateKey}T23:59:59.999Z`) > targetMonthEnd) continue;
    if (!selected || dateKey > selected.dateKey) selected = { subtitle, dateKey };
  }
  if (!selected) return [];
  const selectedSubtitle = selected.subtitle;

  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ item: unknown }>>`
      SELECT x AS item
      FROM "QuickBooksDesktopBackfillPage" p
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(p."payload") = 'array' THEN p."payload" ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS e(x, ord)
      WHERE p."companyId" = ${companyId}
        AND p."requestName" = 'BalanceSheetStandardReportQuery'
        AND x->>'reportSubtitle' = ${selectedSubtitle}
        AND p."jobId" = (
          SELECT p2."jobId"
          FROM "QuickBooksDesktopBackfillPage" p2
          WHERE p2."companyId" = ${companyId}
            AND p2."requestName" = 'BalanceSheetStandardReportQuery'
            AND p2."payload"::jsonb @> jsonb_build_array(jsonb_build_object('reportSubtitle', ${selectedSubtitle}::text))
          ORDER BY p2."createdAt" DESC
          LIMIT 1
        )
      ORDER BY p."jobId", p."pageNumber", e.ord
    `,
    'account-review.latest-values.loadQbdBalanceSheetSnapshotRecords.rows',
  );
  return rows
    .map((row) => row.item)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
}

// The General Ledger history is hundreds of MB for long-lived QBD companies;
// loading it whole times out the request, so filter to the target month in SQL.
async function loadQbdGeneralLedgerRecordsForMonth(
  companyId: string,
  targetMonth: string | null,
): Promise<Record<string, unknown>[]> {
  if (!targetMonth) return loadQbdPageRecords(companyId, 'GeneralDetailReportQuery');
  const monthPrefix = `${targetMonth}%`;
  // Overlapping GL pulls repeat the same days; keep each txn date from the most
  // recent batch that contains it (same rule as the QBD monthly rebuild).
  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ item: unknown }>>`
      WITH month_rows AS (
        SELECT
          x AS item,
          p."batchId" AS "batchId",
          p."createdAt" AS "createdAt",
          p."jobId" AS "jobId",
          p."pageNumber" AS "pageNumber",
          e.ord AS ord,
          (
            SELECT c->>'value'
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(x->'colData') = 'array' THEN x->'colData' ELSE '[]'::jsonb END
            ) c
            WHERE (c->>'colID' = '3' OR lower(regexp_replace(COALESCE(c->>'colTitle', ''), '[^a-zA-Z]', '', 'g')) IN ('txndate', 'date'))
              AND c->>'value' LIKE ${monthPrefix}
            LIMIT 1
          ) AS "txnDate"
        FROM "QuickBooksDesktopBackfillPage" p
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(p."payload") = 'array' THEN p."payload" ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS e(x, ord)
        WHERE p."companyId" = ${companyId}
          AND p."requestName" = 'GeneralDetailReportQuery'
          AND x->>'rowKind' = 'DataRow'
      ),
      dated AS (
        SELECT * FROM month_rows WHERE "txnDate" IS NOT NULL
      ),
      latest_batch_by_date AS (
        SELECT DISTINCT ON ("txnDate") "txnDate", "batchId"
        FROM (
          SELECT "txnDate", "batchId", MAX("createdAt") AS "lastSeen"
          FROM dated
          GROUP BY "txnDate", "batchId"
        ) batch_dates
        ORDER BY "txnDate", "lastSeen" DESC
      )
      SELECT d.item
      FROM dated d
      JOIN latest_batch_by_date l
        ON l."txnDate" = d."txnDate"
       AND l."batchId" IS NOT DISTINCT FROM d."batchId"
      ORDER BY d."jobId", d."pageNumber", d.ord
    `,
    'account-review.latest-values.loadQbdGeneralLedgerRecordsForMonth',
  );
  return rows
    .map((row) => row.item)
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
}

function buildAccountIdAliases(value: unknown): string[] {
  const aliases = new Set<string>();
  const raw = String(value ?? '').trim();
  if (!raw) return [];

  aliases.add(raw);

  const alnum = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (alnum) aliases.add(alnum);

  const digitsOnly = raw.replace(/\D/g, '');
  if (digitsOnly) aliases.add(digitsOnly);

  if (/^\d+$/.test(digitsOnly)) {
    const numeric = Number(digitsOnly);
    if (Number.isFinite(numeric)) aliases.add(String(numeric));

    if (digitsOnly.length >= 4) aliases.add(digitsOnly.slice(0, 4));
    if (digitsOnly.length >= 5) aliases.add(digitsOnly.slice(0, 5));
    if (digitsOnly.length === 4) aliases.add(`${digitsOnly}0`);
    if (digitsOnly.length >= 5 && digitsOnly.endsWith('0')) aliases.add(digitsOnly.slice(0, -1));
  }

  return Array.from(aliases).filter((token) => token.length > 0);
}

function setAccountValueByAliases(valueByKey: Map<string, number>, accountId: unknown, amount: number): void {
  for (const alias of buildAccountIdAliases(accountId)) {
    valueByKey.set(`id:${alias}`, amount);
  }
}

function addAccountLookupAliases(target: Set<string>, accountId: unknown): void {
  for (const alias of buildAccountIdAliases(accountId)) {
    target.add(`id:${alias}`);
  }
}

function hasGlResponsesPayload(value: unknown): boolean {
  const payload = asObjectPayload(value);
  if (!payload) return false;
  return Array.isArray(payload.glResponses) && payload.glResponses.length > 0;
}

function collectValuesFromInforPayload(rawPayload: unknown, targetMonth: string | null): Map<string, number> {
  const valueByKey = new Map<string, number>();
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return valueByKey;
  }
  const payload = rawPayload as Record<string, unknown>;
  const glResponses = Array.isArray(payload.glResponses) ? payload.glResponses : [];
  const accountAccumulator = new Map<string, number>();

  for (const entry of glResponses) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const entryRecord = entry as Record<string, unknown>;
    const response =
      entryRecord.response && typeof entryRecord.response === 'object' && !Array.isArray(entryRecord.response)
        ? (entryRecord.response as Record<string, unknown>)
        : null;
    const items =
      Array.isArray(response?.Items) ? (response?.Items as unknown[])
      : Array.isArray(response?.items) ? (response?.items as unknown[])
      : Array.isArray(entryRecord.Items) ? (entryRecord.Items as unknown[])
      : [];

    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const acct = String(readAny(row, ['Acct', 'AcctNum', 'Account', 'account', 'accountId', 'accountCode']) ?? '').trim();
      if (!acct) continue;

      const year = normalizeNumber(readAny(row, ['ControlYear', 'controlYear', 'FiscalYear', 'fiscalYear']));
      const period = normalizeNumber(readAny(row, ['ControlPeriod', 'controlPeriod', 'FiscalPeriod', 'fiscalPeriod']));
      const rowMonth =
        year >= 1900 && period >= 1 && period <= 12
          ? `${Math.trunc(year)}-${String(Math.trunc(period)).padStart(2, '0')}`
          : toYearMonth(readAny(row, ['PeriodEndDate', 'periodEndDate', 'TransDate', 'transDate', 'RecordDate', 'recordDate', 'Date', 'date']));
      if (targetMonth && rowMonth && rowMonth !== targetMonth) continue;

      const amount = normalizeNumber(
        readAny(row, [
          'EndBalance',
          'endBalance',
          'EndingBalance',
          'endingBalance',
          'Balance',
          'balance',
          'PeriodEndBalance',
          'periodEndBalance',
          'YtdBalance',
          'ytdBalance',
        ]),
      );
      accountAccumulator.set(acct, Number(accountAccumulator.get(acct) || 0) + amount);

      const name = String(
        readAny(row, ['Description', 'description', 'AcctDesc', 'accountName', 'Name', 'name']) ?? '',
      )
        .trim()
        .toLowerCase();
      if (name) valueByKey.set(`name:${name}`, amount);
    }
  }

  for (const [acct, amount] of accountAccumulator.entries()) {
    setAccountValueByAliases(valueByKey, acct, amount);
  }
  return valueByKey;
}

async function collectValuesFromApiSyncLogs(companyId: string, targetMonth: string | null): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const accountAccumulator = new Map<string, number>();
  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ item: unknown }>>`
    WITH logs AS (
      SELECT l."errorDetails"->'response'->'Items' AS items
      FROM "ApiSyncLog" l
      WHERE l."companyId" = ${companyId}
        AND l.platform = 'INFOR_M3'
        AND l.status = 'success'
        AND UPPER(COALESCE(l."errorDetails"->>'miProgram','')) IN ('SLGLTRANS')
        AND jsonb_typeof(l."errorDetails"->'response'->'Items') = 'array'
    ),
    ledger_rows AS (
      SELECT x.value AS item
      FROM logs
      CROSS JOIN LATERAL jsonb_array_elements(items) x
    )
    SELECT item
    FROM ledger_rows
  `,
    'account-review.latest-values.collectValuesFromApiSyncLogs',
  );

  for (const row of rows || []) {
    if (!row?.item || typeof row.item !== 'object' || Array.isArray(row.item)) continue;
    const item = row.item as Record<string, unknown>;
    const acct = String(readAny(item, ['Acct', 'AcctNum', 'Account', 'account', 'accountId', 'accountCode']) ?? '').trim();
    if (!acct) continue;
    const year = normalizeNumber(readAny(item, ['ControlYear', 'controlYear', 'FiscalYear', 'fiscalYear']));
    const period = normalizeNumber(readAny(item, ['ControlPeriod', 'controlPeriod', 'FiscalPeriod', 'fiscalPeriod']));
    const rowMonth =
      year >= 1900 && period >= 1 && period <= 12
        ? `${Math.trunc(year)}-${String(Math.trunc(period)).padStart(2, '0')}`
        : toYearMonth(readAny(item, ['PeriodEndDate', 'periodEndDate', 'TransDate', 'transDate', 'RecordDate', 'recordDate', 'Date', 'date']));
    if (targetMonth && rowMonth && rowMonth !== targetMonth) continue;

    const signedAmountFallback = (() => {
      const explicitSigned = readAny(item, ['SignedAmount', 'signedAmount', 'DomAmount', 'domAmount', 'Amount', 'amount']);
      if (explicitSigned !== undefined && explicitSigned !== null && String(explicitSigned).trim() !== '') {
        return normalizeNumber(explicitSigned);
      }
      const debit = normalizeNumber(readAny(item, ['Debit', 'debit', 'DebitAmount', 'debitAmount']));
      const credit = normalizeNumber(readAny(item, ['Credit', 'credit', 'CreditAmount', 'creditAmount']));
      if (debit !== 0 || credit !== 0) return debit - credit;
      return 0;
    })();
    const amount = normalizeNumber(
      readAny(item, [
        'EndBalance',
        'endBalance',
        'EndingBalance',
        'endingBalance',
        'Balance',
        'balance',
        'PeriodEndBalance',
        'periodEndBalance',
        'YtdBalance',
        'ytdBalance',
      ]),
    ) || signedAmountFallback;
    accountAccumulator.set(acct, Number(accountAccumulator.get(acct) || 0) + amount);
    const name = String(readAny(item, ['Description', 'description', 'AcctDesc', 'accountName', 'Name', 'name']) ?? '')
      .trim()
      .toLowerCase();
    if (name) valueByKey.set(`name:${name}`, amount);
  }

  for (const [acct, amount] of accountAccumulator.entries()) {
    setAccountValueByAliases(valueByKey, acct, amount);
  }
  return valueByKey;
}

async function collectValuesFromPeriodBalanceLogs(companyId: string, targetMonth: string | null): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const accountAccumulator = new Map<string, number>();
  if (!targetMonth) return valueByKey;

  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ item: unknown }>>`
    WITH logs AS (
      SELECT l."errorDetails"->'response'->'Items' AS items
      FROM "ApiSyncLog" l
      WHERE l."companyId" = ${companyId}
        AND l.platform = 'INFOR_M3'
        AND l.status = 'success'
        AND UPPER(COALESCE(l."errorDetails"->>'miProgram','')) IN ('GLACCTPERIODBALANCES')
        AND jsonb_typeof(l."errorDetails"->'response'->'Items') = 'array'
    ),
    ledger_rows AS (
      SELECT x.value AS item
      FROM logs
      CROSS JOIN LATERAL jsonb_array_elements(items) x
    )
    SELECT item
    FROM ledger_rows
  `,
    'account-review.latest-values.collectValuesFromPeriodBalanceLogs',
  );

  let hasTruePeriodBalanceShape = false;
  for (const row of rows || []) {
    if (!row?.item || typeof row.item !== 'object' || Array.isArray(row.item)) continue;
    const item = row.item as Record<string, unknown>;
    const hasFiscal = readAny(item, ['FiscalYear', 'fiscalYear', 'FiscalPeriod', 'fiscalPeriod']) !== undefined;
    const hasEndBalance = readAny(item, ['EndBalance', 'endBalance', 'PeriodEndBalance', 'periodEndBalance']) !== undefined;
    if (!hasFiscal || !hasEndBalance) continue;
    hasTruePeriodBalanceShape = true;
    const acct = String(readAny(item, ['Acct', 'AcctNum', 'Account', 'account', 'accountId', 'accountCode']) ?? '').trim();
    if (!acct) continue;
    const year = normalizeNumber(readAny(item, ['FiscalYear', 'fiscalYear', 'ControlYear', 'controlYear']));
    const period = normalizeNumber(readAny(item, ['FiscalPeriod', 'fiscalPeriod', 'ControlPeriod', 'controlPeriod']));
    const rowMonth =
      year >= 1900 && period >= 1 && period <= 12
        ? `${Math.trunc(year)}-${String(Math.trunc(period)).padStart(2, '0')}`
        : toYearMonth(readAny(item, ['PeriodEndDate', 'periodEndDate', 'TransDate', 'transDate', 'RecordDate', 'recordDate', 'Date', 'date']));
    if (rowMonth !== targetMonth) continue;

    const amount = normalizeNumber(
      readAny(item, [
        'EndBalance',
        'endBalance',
        'EndingBalance',
        'endingBalance',
        'PeriodEndBalance',
        'periodEndBalance',
      ])
    );
    accountAccumulator.set(acct, Number(accountAccumulator.get(acct) || 0) + amount);
    const name = String(readAny(item, ['Description', 'description', 'AcctDesc', 'accountName', 'Name', 'name']) ?? '')
      .trim()
      .toLowerCase();
    if (name) valueByKey.set(`name:${name}`, amount);
  }

  for (const [acct, amount] of accountAccumulator.entries()) {
    setAccountValueByAliases(valueByKey, acct, amount);
  }

  if (!hasTruePeriodBalanceShape) {
    return new Map<string, number>();
  }
  return valueByKey;
}

async function collectValuesFromGlTransactionFacts(companyId: string, targetMonth: string | null): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const monthEnd = resolveMonthEndUtc(targetMonth);
  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ accountId: string; amount: number; accountName: string | null }>>`
    WITH account_balances AS (
      SELECT
        TRIM("accountId") AS "accountId",
        SUM("signedAmount")::double precision AS amount
      FROM "GLTransactionFact"
      WHERE "companyId" = ${companyId}
        ${monthEnd ? Prisma.sql`AND "transDate" <= ${monthEnd}` : Prisma.empty}
      GROUP BY 1
    ),
    account_names AS (
      SELECT DISTINCT ON (TRIM("accountId"))
        TRIM("accountId") AS "accountId",
        NULLIF(TRIM(COALESCE("accountName", '')), '') AS "accountName"
      FROM "GLTransactionFact"
      WHERE "companyId" = ${companyId}
        ${monthEnd ? Prisma.sql`AND "transDate" <= ${monthEnd}` : Prisma.empty}
      ORDER BY TRIM("accountId"), "transDate" DESC
    )
    SELECT
      b."accountId",
      b.amount,
      n."accountName"
    FROM account_balances b
    LEFT JOIN account_names n
      ON n."accountId" = b."accountId"
  `,
    'account-review.latest-values.collectValuesFromGlTransactionFacts',
  );

  for (const row of rows || []) {
    const acct = String(row.accountId || '').trim();
    if (!acct) continue;
    const amount = normalizeNumber(row.amount);
    setAccountValueByAliases(valueByKey, acct, amount);
    const name = String(row.accountName || '').trim().toLowerCase();
    if (name) valueByKey.set(`name:${name}`, amount);
  }

  return valueByKey;
}

/**
 * Trusted, per-account end-of-period balance for balance-sheet accounts.
 *
 * Picks the most recent BalanceSheetAccountAnchor <= month-end, then for each
 * anchored account computes
 *   value = openingBalance + SUM(GLTransactionFact.signedAmount)
 *           where transDate > anchorDate AND transDate <= monthEnd
 * which is the same anchor + delta pattern the daily balance sheet uses.
 *
 * Only emits id:* and name:* aliases. The caller decides precedence; this
 * function never returns rollup target:* keys.
 */
async function collectValuesFromPerAccountAnchors(
  companyId: string,
  targetMonth: string | null,
): Promise<{ values: Map<string, number>; anchorDate: Date | null; accountCount: number }> {
  const valueByKey = new Map<string, number>();
  const monthEnd = resolveMonthEndUtc(targetMonth);
  if (!monthEnd) {
    return { values: valueByKey, anchorDate: null, accountCount: 0 };
  }

  const anchorDateRows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ anchorDate: Date }>>`
      SELECT "anchorDate"
      FROM "BalanceSheetAccountAnchor"
      WHERE "companyId" = ${companyId}
        AND "anchorDate" <= ${monthEnd}
      ORDER BY "anchorDate" DESC
      LIMIT 1
    `,
    'account-review.latest-values.collectValuesFromPerAccountAnchors.anchorDate',
  );
  const anchorDate = anchorDateRows[0]?.anchorDate ?? null;
  if (!anchorDate) {
    return { values: valueByKey, anchorDate: null, accountCount: 0 };
  }

  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{
      accountId: string;
      accountName: string | null;
      accountCode: string | null;
      openingBalance: number;
      delta: number | null;
    }>>`
      WITH anchors AS (
        SELECT
          TRIM("accountId") AS "accountId",
          NULLIF(TRIM(COALESCE("accountName", '')), '') AS "accountName",
          NULLIF(TRIM(COALESCE("accountCode", '')), '') AS "accountCode",
          "openingBalance"::double precision AS "openingBalance"
        FROM "BalanceSheetAccountAnchor"
        WHERE "companyId" = ${companyId}
          AND "anchorDate" = ${anchorDate}
      ),
      deltas AS (
        SELECT
          TRIM(g."accountId") AS "accountId",
          SUM(g."signedAmount")::double precision AS "delta"
        FROM "GLTransactionFact" g
        WHERE g."companyId" = ${companyId}
          AND g."transDate" > ${anchorDate}
          AND g."transDate" <= ${monthEnd}
          AND TRIM(g."accountId") IN (SELECT "accountId" FROM anchors)
        GROUP BY 1
      )
      SELECT
        a."accountId",
        a."accountName",
        a."accountCode",
        a."openingBalance",
        d."delta"
      FROM anchors a
      LEFT JOIN deltas d ON d."accountId" = a."accountId"
    `,
    'account-review.latest-values.collectValuesFromPerAccountAnchors.compute',
  );

  let accountCount = 0;
  for (const row of rows || []) {
    const acct = String(row.accountId || '').trim();
    if (!acct) continue;
    const opening = normalizeNumber(row.openingBalance);
    const delta = normalizeNumber(row.delta);
    const value = opening + delta;
    accountCount += 1;
    setAccountValueByAliases(valueByKey, acct, value);
    const code = String(row.accountCode || '').trim();
    if (code) setAccountValueByAliases(valueByKey, code, value);
    const name = String(row.accountName || '').trim().toLowerCase();
    if (name) valueByKey.set(`name:${name}`, value);
  }

  return { values: valueByKey, anchorDate, accountCount };
}

async function collectMonthlyMovementFromGlTransactionFacts(companyId: string, targetMonth: string | null): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const monthStart = resolveMonthStartUtc(targetMonth);
  const monthEnd = resolveMonthEndUtc(targetMonth);
  if (!monthStart || !monthEnd) return valueByKey;

  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ accountId: string; amount: number; accountName: string | null }>>`
    WITH account_movements AS (
      SELECT
        TRIM("accountId") AS "accountId",
        SUM("signedAmount")::double precision AS amount
      FROM "GLTransactionFact"
      WHERE "companyId" = ${companyId}
        AND "transDate" >= ${monthStart}
        AND "transDate" <= ${monthEnd}
      GROUP BY 1
    ),
    account_names AS (
      SELECT DISTINCT ON (TRIM("accountId"))
        TRIM("accountId") AS "accountId",
        NULLIF(TRIM(COALESCE("accountName", '')), '') AS "accountName"
      FROM "GLTransactionFact"
      WHERE "companyId" = ${companyId}
        AND "transDate" >= ${monthStart}
        AND "transDate" <= ${monthEnd}
      ORDER BY TRIM("accountId"), "transDate" DESC
    )
    SELECT
      m."accountId",
      m.amount,
      n."accountName"
    FROM account_movements m
    LEFT JOIN account_names n
      ON n."accountId" = m."accountId"
  `,
    'account-review.latest-values.collectMonthlyMovementFromGlTransactionFacts',
  );

  for (const row of rows || []) {
    const acct = String(row.accountId || '').trim();
    if (!acct) continue;
    const amount = normalizeNumber(row.amount);
    setAccountValueByAliases(valueByKey, acct, amount);
    const name = String(row.accountName || '').trim().toLowerCase();
    if (name) valueByKey.set(`name:${name}`, amount);
  }
  return valueByKey;
}

async function collectAllMappedValuesFromMonthlyFinancial(
  companyId: string,
  targetMonth: string | null
): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const monthlyRows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT *
    FROM "MonthlyFinancial" mf
    WHERE mf."companyId" = ${companyId}
      ${
        targetMonth
          ? Prisma.sql`AND to_char(date_trunc('month', mf."monthDate"), 'YYYY-MM') = ${targetMonth}`
          : Prisma.empty
      }
    ORDER BY mf."monthDate" DESC, mf."createdAt" DESC
    LIMIT 1
  `,
    'account-review.latest-values.collectAllMappedValuesFromMonthlyFinancial.monthlyRows',
  );
  const monthly = monthlyRows[0] || null;
  if (!monthly) return valueByKey;

  const mappings = await withPrismaReconnectRetry(
    () =>
      prisma.accountMapping.findMany({
        where: {
          companyId,
          targetField: { notIn: ['', 'unmapped', 'UNMAPPED', 'ignored', 'IGNORED'] },
        },
        select: {
          accountName: true,
          accountId: true,
          accountCode: true,
          targetField: true,
        },
      }),
    'account-review.latest-values.collectAllMappedValuesFromMonthlyFinancial.mappings',
  );

  const mappingsByTarget = new Map<string, typeof mappings>();
  for (const mapping of mappings) {
    const targetField = String(mapping.targetField || '').trim();
    const normalizedTarget = normalizeTargetField(targetField);
    if (!normalizedTarget) continue;
    if (!mappingsByTarget.has(normalizedTarget)) mappingsByTarget.set(normalizedTarget, []);
    mappingsByTarget.get(normalizedTarget)!.push(mapping);
  }

  for (const [normalizedTarget, targetMappings] of mappingsByTarget.entries()) {
    const sample = targetMappings[0];
    const rawTargetField = String(sample?.targetField || '').trim();
    if (!rawTargetField) continue;
    const amount = normalizeNumber((monthly as Record<string, unknown>)[rawTargetField]);

    // Guardrail: do not fan out one rolled-up monthly target amount (e.g. payroll)
    // to every mapped account under that target.
    if (targetMappings.length !== 1) {
      continue;
    }

    const mapping = targetMappings[0];
    const accountId = String(mapping.accountId || '').trim();
    const accountCode = String(mapping.accountCode || '').trim();
    const accountName = String(mapping.accountName || '').trim().toLowerCase();

    if (accountId) setAccountValueByAliases(valueByKey, accountId, amount);
    if (accountCode) setAccountValueByAliases(valueByKey, accountCode, amount);
    if (accountName) valueByKey.set(`name:${accountName}`, amount);
  }

  return valueByKey;
}

async function hasQuickBooksDesktopBackfillPages(companyId: string): Promise<boolean> {
  const rows = await withPrismaReconnectRetry(
    () => prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM "QuickBooksDesktopBackfillPage"
      WHERE "companyId" = ${companyId}
        AND "requestName" = 'AccountQuery'
    `,
    'account-review.latest-values.hasQuickBooksDesktopBackfillPages',
  );
  return Number(rows[0]?.count || 0) > 0;
}

async function collectValuesFromQuickBooksDesktopReports(
  companyId: string,
  targetMonth: string | null,
  mappings: Array<{ accountId: string | null; accountCode: string | null; accountName: string | null; targetField: string | null }>
): Promise<Map<string, number>> {
  const valueByKey = new Map<string, number>();
  const mappingByKey = new Map<string, { accountId: string; accountCode: string; accountName: string; targetField: string }>();
  for (const mapping of mappings) {
    const normalizedMapping = {
      accountId: String(mapping.accountId || '').trim(),
      accountCode: String(mapping.accountCode || '').trim(),
      accountName: String(mapping.accountName || '').trim(),
      targetField: String(mapping.targetField || '').trim(),
    };
    for (const identity of [normalizedMapping.accountId, normalizedMapping.accountCode, normalizedMapping.accountName]) {
      for (const key of qbdAccountLookupKeys(identity)) {
        if (!mappingByKey.has(key)) mappingByKey.set(key, normalizedMapping);
      }
    }
  }

  const setMappedAccountValue = (accountNameRaw: unknown, amount: number, isIncomeStatement = false) => {
    const accountName = String(accountNameRaw || '').trim();
    if (!accountName || /^total\b/i.test(accountName)) return;
    let mapping: { accountId: string; accountCode: string; accountName: string; targetField: string } | undefined;
    for (const key of qbdAccountLookupKeys(accountName)) {
      mapping = mappingByKey.get(key);
      if (mapping) break;
    }
    const signedAmount = isIncomeStatement && (
      mapping?.targetField === 'revenue' ||
      mapping?.targetField.startsWith('rev_') ||
      mapping?.targetField === 'nonOperatingIncome'
    )
      ? amount * -1
      : amount;
    valueByKey.set(`name:${qbdLookupKey(accountName)}`, signedAmount);
    if (!mapping) return;
    if (mapping.accountId) setAccountValueByAliases(valueByKey, mapping.accountId, signedAmount);
    if (mapping.accountCode) setAccountValueByAliases(valueByKey, mapping.accountCode, signedAmount);
    if (mapping.accountName) valueByKey.set(`name:${qbdLookupKey(mapping.accountName)}`, signedAmount);
  };

  const targetMonthEnd = resolveMonthEndUtc(targetMonth);
  const balanceRows = await loadQbdBalanceSheetSnapshotRecords(companyId, targetMonthEnd);
  const balanceRowsByReportDate = new Map<string, Record<string, unknown>[]>();
  for (const row of balanceRows) {
    const reportDateKey = qbdBalanceSheetReportDateKey([row]);
    if (!reportDateKey) continue;
    const snapshotRows = balanceRowsByReportDate.get(reportDateKey) || [];
    snapshotRows.push(row);
    balanceRowsByReportDate.set(reportDateKey, snapshotRows);
  }
  const eligibleBalanceSheetDates = Array.from(balanceRowsByReportDate.keys())
    .filter((dateKey) => !targetMonthEnd || new Date(`${dateKey}T23:59:59.999Z`) <= targetMonthEnd)
    .sort();
  const selectedBalanceSheetDate = eligibleBalanceSheetDates[eligibleBalanceSheetDates.length - 1] || null;
  const selectedBalanceRows = selectedBalanceSheetDate
    ? balanceRowsByReportDate.get(selectedBalanceSheetDate) || []
    : [];
  for (const row of selectedBalanceRows) {
    const rowType = String(row.rowType || '').trim().toLowerCase();
    if (rowType && rowType !== 'account') continue;
    if (!rowType && String(row.rowKind || '').trim() !== 'DataRow') continue;
    const accountName = qbdReportAccountName(row);
    setMappedAccountValue(accountName, qbdReportAmount(row));
  }

  const generalLedgerRows = await loadQbdGeneralLedgerRecordsForMonth(companyId, targetMonth);
  const pnlMovementsByAccount = new Map<string, number>();
  for (const row of generalLedgerRows) {
    if (String(row.rowKind || '').trim() !== 'DataRow') continue;
    const dateKey = toYearMonth(qbdReportColValueByTitle(row, ['Txn Date', 'Date'], ['3']));
    if (targetMonth && dateKey && dateKey !== targetMonth) continue;
    if (targetMonth && !dateKey) continue;
    const accountName = qbdReportAccountName(row);
    if (!accountName) continue;
    const amount = normalizeNumber(qbdReportColValueByTitle(row, ['Amount'], ['8']));
    pnlMovementsByAccount.set(accountName, Number(pnlMovementsByAccount.get(accountName) || 0) + amount);
  }
  for (const [accountName, amount] of pnlMovementsByAccount.entries()) {
    setMappedAccountValue(accountName, amount, true);
  }

  return valueByKey;
}

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const searchParams = request.nextUrl.searchParams;
    const companyId = String(searchParams.get('companyId') || '').trim();
    const targetMonthRaw = String(searchParams.get('targetMonth') || '').trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(targetMonthRaw) ? targetMonthRaw : null;
    const forceRefreshRaw = String(searchParams.get('forceRefresh') || '').trim().toLowerCase();
    const forceRefresh = forceRefreshRaw === '1' || forceRefreshRaw === 'true' || forceRefreshRaw === 'yes';
    const cacheKey = `${companyId}|${targetMonth || ''}`;

    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    }
    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) {
      await auditForbiddenAccess('AccountReviewLatestValues', companyId, 'READ');
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (forceRefresh) {
      latestValuesResponseCache.delete(cacheKey);
    }
    const cached = latestValuesResponseCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.cachedAt < LATEST_VALUES_CACHE_TTL_MS) {
      return NextResponse.json(await presentCompanyJson(request, companyId, cached.payload));
    }

    let payload: Record<string, unknown> | null = null;
    let computeError: string | null = null;
    try {
      payload = await buildLatestValuesPayload(companyId, targetMonth);
    } catch (error) {
      computeError = error instanceof Error ? error.message : 'Unknown error';
      console.error('[account-review/latest-values] compute failed; falling back to last saved values', error);
    }

    const hasValues = Number(payload?.count || 0) > 0;
    if (payload && hasValues) {
      latestValuesResponseCache.set(cacheKey, { cachedAt: Date.now(), payload });
      await writeDerivedApiCache({
        namespace: LAST_GOOD_VALUES_NAMESPACE,
        cacheKey,
        dataVersion: 'v1',
        payload: { ...payload, savedAt: new Date().toISOString() },
        ttlSeconds: LAST_GOOD_VALUES_TTL_SECONDS,
      }).catch((error) => {
        console.warn('[account-review/latest-values] failed to save last good values', error);
      });
      return NextResponse.json(await presentCompanyJson(request, companyId, payload));
    }

    const lastGood = await readLatestDerivedApiCache<Record<string, unknown>>({
      namespace: LAST_GOOD_VALUES_NAMESPACE,
      cacheKey,
    }).catch(() => null);
    if (lastGood && Number(lastGood.count || 0) > 0) {
      return NextResponse.json(
        await presentCompanyJson(request, companyId, { ...lastGood, stale: true, staleReason: computeError || 'no-values' }),
      );
    }

    if (payload) {
      return NextResponse.json(await presentCompanyJson(request, companyId, payload));
    }
    return NextResponse.json(
      { ok: false, error: 'Failed to load account review latest values', details: computeError },
      { status: 500 },
    );
  } catch (error) {
    const details = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      {
        ok: false,
        error: 'Failed to load account review latest values',
        details,
      },
      { status: 500 },
    );
  }
}

async function buildLatestValuesPayload(
  companyId: string,
  targetMonth: string | null,
): Promise<Record<string, unknown>> {
  const company = await withPrismaReconnectRetry(
    () =>
      prisma.company.findUnique({
        where: { id: companyId },
        select: { accountingSystem: true },
      }),
    'account-review.latest-values.get.company',
  );
  const accountingSystem = String(company?.accountingSystem || '').trim().toUpperCase();
  const isGroupB = GROUP_B_ACCOUNTING_SYSTEMS.has(accountingSystem);

  // Account Review displays every seeded account, including accounts that are
  // not yet mapped to a financial-statement target. QBD report values must
  // therefore receive the complete account list for ID/code/name aliasing.
  const mappings = await withPrismaReconnectRetry(
    () =>
      prisma.accountMapping.findMany({
        where: {
          companyId,
        },
        select: {
          accountId: true,
          accountCode: true,
          accountName: true,
          targetField: true,
        },
      }),
    'account-review.latest-values.get.mappings',
  );
  const bsAccountKeySet = new Set<string>();
  for (const mapping of mappings) {
    const normalizedTarget = normalizeTargetField(mapping.targetField);
    if (!BS_TARGET_FIELDS.has(normalizedTarget)) continue;
    const id = String(mapping.accountId || '').trim();
    const code = String(mapping.accountCode || '').trim();
    if (id) {
      addAccountLookupAliases(bsAccountKeySet, id);
    }
    if (code) {
      addAccountLookupAliases(bsAccountKeySet, code);
    }
    const name = String(mapping.accountName || '').trim().toLowerCase();
    if (name) bsAccountKeySet.add(`name:${name}`);
  }

  const valueByKey = new Map<string, number>();
  let perAccountAnchorResult: {
    values: Map<string, number>;
    anchorDate: Date | null;
    accountCount: number;
  } = { values: new Map(), anchorDate: null, accountCount: 0 };

  if (isGroupB) {
    // Group B (QuickBooks / Xero / Sage on-prem): P&L values come from the
    // safe 1:1 MonthlyFinancial[targetField] collector. Multi-mapped targets
    // stay N/A instead of fanning out one rollup amount to many accounts.
    const monthlyAll = await collectAllMappedValuesFromMonthlyFinancial(companyId, targetMonth);
    for (const [key, value] of monthlyAll.entries()) {
      valueByKey.set(key, value);
    }

    // QuickBooks Desktop / Enterprise reprocess can also persist trusted
    // per-account balance-sheet anchors from BalanceSheetStandardReportQuery.
    // Use those for BS account rows so Account Review can show actual
    // account-level current values without fanning out MonthlyFinancial
    // rollups like fixedAssets or loc.
    const isQuickBooksDesktopAccountReview =
      accountingSystem === 'QUICKBOOKS_DESKTOP' ||
      accountingSystem === 'QUICKBOOKS_ENTERPRISE' ||
      (accountingSystem === 'QUICKBOOKS' && await hasQuickBooksDesktopBackfillPages(companyId));
    if (isQuickBooksDesktopAccountReview) {
      const qbdReportValues = await collectValuesFromQuickBooksDesktopReports(companyId, targetMonth, mappings);
      for (const [key, value] of qbdReportValues.entries()) {
        valueByKey.set(key, value);
      }

      perAccountAnchorResult = await collectValuesFromPerAccountAnchors(companyId, targetMonth);
      for (const [key, value] of perAccountAnchorResult.values.entries()) {
        if (!bsAccountKeySet.has(key)) continue;
        valueByKey.set(key, value);
      }
    }
  } else {
    // Group A ("Big ERP" pattern): Infor M3/CSI, Sage Intacct, Vista Cloud,
    // NetSuite, Acumatica, Odoo, Dynamics 365.
    //
    // Resolution order (lowest -> highest priority; later writes win):
    //   1. MonthlyFinancial 1:1 baseline (last-resort for both BS and P&L)
    //   2. Infor connection-metadata snapshot + SLGLTRANS logs (P&L only)
    //   3. GLACCTPERIODBALANCES (BS only, M3-native EOM)
    //   4. Cumulative GLTransactionFact through monthEnd (BS only)
    //   5. Monthly GLTransactionFact movement (P&L only) – primary P&L source
    //   6. BalanceSheetAccountAnchor + GL delta (BS only) – authoritative
    //
    // The bsAccountKeySet guard is applied to every fallback so movement /
    // snapshot values can never be written into a BS account row, and EOM
    // balance sources can never be written into a P&L row.

    // 1. MonthlyFinancial 1:1 baseline.
    const monthlyBaseline = await collectAllMappedValuesFromMonthlyFinancial(companyId, targetMonth);
    for (const [key, value] of monthlyBaseline.entries()) {
      valueByKey.set(key, value);
    }

    // 2. Tertiary P&L fallbacks – Infor connection-metadata snapshot and
    // SLGLTRANS log items. Only relevant when the company is Infor; for
    // other Group A systems the AccountingConnection row will not carry
    // these payloads and the collectors return empty maps.
    const isInfor = accountingSystem === 'INFOR_M3' || accountingSystem === 'INFOR_CSI';
    if (isInfor) {
      const rows = await withPrismaReconnectRetry(
        () => prisma.$queryRaw<Array<{ csiFinancial: unknown; m3Financial: unknown; csiCoa: unknown; m3Coa: unknown }>>`
        SELECT
          "connectionMetadata"->'inforCsiFinancialPayload' AS "csiFinancial",
          "connectionMetadata"->'inforM3FinancialPayload' AS "m3Financial",
          "connectionMetadata"->'inforCsiCoaPayload' AS "csiCoa",
          "connectionMetadata"->'inforM3CoaPayload' AS "m3Coa"
        FROM "AccountingConnection"
        WHERE "companyId" = ${companyId}
          AND platform = 'INFOR_M3'
        LIMIT 1
      `,
        'account-review.latest-values.get.accounting-connection',
      );
      const payloadRow = rows[0] || null;
      const metadataPayload = hasGlResponsesPayload(payloadRow?.csiFinancial)
        ? asObjectPayload(payloadRow?.csiFinancial)
        : hasGlResponsesPayload(payloadRow?.csiCoa)
          ? asObjectPayload(payloadRow?.csiCoa)
          : hasGlResponsesPayload(payloadRow?.m3Financial)
            ? asObjectPayload(payloadRow?.m3Financial)
            : hasGlResponsesPayload(payloadRow?.m3Coa)
              ? asObjectPayload(payloadRow?.m3Coa)
              : asObjectPayload(payloadRow?.csiFinancial) ||
                asObjectPayload(payloadRow?.csiCoa) ||
                asObjectPayload(payloadRow?.m3Financial) ||
                asObjectPayload(payloadRow?.m3Coa) ||
                null;
      const inforSnapshot = collectValuesFromInforPayload(metadataPayload, targetMonth);
      for (const [key, value] of inforSnapshot.entries()) {
        if (bsAccountKeySet.has(key)) continue;
        valueByKey.set(key, value);
      }
      const apiSyncValues = await collectValuesFromApiSyncLogs(companyId, targetMonth);
      for (const [key, value] of apiSyncValues.entries()) {
        if (bsAccountKeySet.has(key)) continue;
        valueByKey.set(key, value);
      }
    }

    // 3. GLACCTPERIODBALANCES – Infor M3 native period-end balances.
    // BS-only. Acts as a fallback when no anchor exists for an account.
    if (accountingSystem === 'INFOR_M3') {
      const periodValues = await collectValuesFromPeriodBalanceLogs(companyId, targetMonth);
      for (const [key, value] of periodValues.entries()) {
        if (!bsAccountKeySet.has(key)) continue;
        valueByKey.set(key, value);
      }
    }

    // 4. Cumulative GLTransactionFact through monthEnd. BS-only.
    const factValues = await collectValuesFromGlTransactionFacts(companyId, targetMonth);
    for (const [key, value] of factValues.entries()) {
      if (!bsAccountKeySet.has(key)) continue;
      valueByKey.set(key, value);
    }

    // 5. Monthly GLTransactionFact movement. P&L-only, primary source.
    const monthMovementValues = await collectMonthlyMovementFromGlTransactionFacts(companyId, targetMonth);
    for (const [key, value] of monthMovementValues.entries()) {
      if (bsAccountKeySet.has(key)) continue;
      valueByKey.set(key, value);
    }

    // 6. Per-account BalanceSheetAccountAnchor + GL delta. BS-only,
    // authoritative – mirrors lib/financial/daily-bs-from-gl.ts so EOM
    // balances include pre-ingest activity (cash, fixed assets,
    // accumulated depreciation, etc. with non-zero opening balances).
    perAccountAnchorResult = await collectValuesFromPerAccountAnchors(companyId, targetMonth);
    for (const [key, value] of perAccountAnchorResult.values.entries()) {
      valueByKey.set(key, value);
    }
  }

  return {
    ok: true,
    companyId,
    targetMonth,
    accountingSystem,
    resolutionGroup: isGroupB ? 'B_QUICKBOOKS_PATTERN' : 'A_BIG_ERP_PATTERN',
    count: valueByKey.size,
    values: Object.fromEntries(valueByKey.entries()),
    perAccountAnchor: perAccountAnchorResult.anchorDate
      ? {
          anchorDate: perAccountAnchorResult.anchorDate.toISOString().slice(0, 10),
          accountsWithAnchor: perAccountAnchorResult.accountCount,
        }
      : null,
  };
}
