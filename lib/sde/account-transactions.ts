import prisma from '@/lib/prisma';
import { withPrismaReconnectRetry } from '@/lib/prisma-retry';
import { loadQbdGeneralLedgerDetailRows } from '@/lib/quickbooks-desktop/account-books';

const MAX_TRANSACTIONS = 5_000;

export type AccountTransaction = {
  date: string;
  type: string;
  num: string;
  /** Vendor / customer / payee; used to group transactions. */
  name: string;
  memo: string;
  amount: number;
};

export type AccountTransactionsResult = {
  mappingId: string;
  accountName: string;
  window: { start: string; end: string };
  available: boolean;
  source: 'gl_transaction_fact' | 'qbd_general_ledger' | null;
  reason: string | null;
  transactions: AccountTransaction[];
  total: number;
  truncated: boolean;
};

function lookupKey(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function ltmWindow(asOfMonth: string): { start: Date; end: Date } {
  const m = asOfMonth.match(/^(\d{4})-(\d{2})$/);
  const now = new Date();
  const year = m ? Number(m[1]) : now.getUTCFullYear();
  const month = m ? Number(m[2]) : now.getUTCMonth() + 1;
  return {
    start: new Date(Date.UTC(year, month - 12, 1)),
    end: new Date(Date.UTC(year, month, 0)),
  };
}

/** Flip signs so the account's total reads positive, matching the magnitude shown in the account list. */
function orientToAccount(rows: AccountTransaction[]): { rows: AccountTransaction[]; total: number } {
  const signed = rows.reduce((s, r) => s + r.amount, 0);
  const sign = signed < 0 ? -1 : 1;
  return {
    rows: sign === 1 ? rows : rows.map((r) => ({ ...r, amount: -r.amount })),
    total: Math.abs(signed),
  };
}

type GlFactRow = {
  transDate: Date;
  signedAmount: number;
  sourceTransaction: string | null;
  ref: string | null;
  description: string | null;
  sourcePlatform: string | null;
};

async function loadGlFactRows(
  companyId: string,
  mapping: { accountId: string | null; accountCode: string | null; accountName: string },
  start: Date,
  end: Date,
): Promise<GlFactRow[]> {
  const endExclusive = new Date(end.getTime() + 86_400_000);
  const ids = [mapping.accountId, mapping.accountCode].map((v) => String(v || '').trim()).filter(Boolean);
  if (ids.length > 0) {
    const byId = await withPrismaReconnectRetry(
      () => prisma.$queryRaw<GlFactRow[]>`
        SELECT g."transDate", g."signedAmount"::float8 AS "signedAmount", g."sourceTransaction", g."ref",
          g."description", g."sourcePlatform"
        FROM "GLTransactionFact" g
        WHERE g."companyId" = ${companyId}
          AND g."transDate" >= ${start}
          AND g."transDate" < ${endExclusive}
          AND TRIM(g."accountId") = ANY(${ids}::text[])
        ORDER BY g."transDate" DESC
        LIMIT ${MAX_TRANSACTIONS + 1}
      `,
      'sde-account-transactions.glFactsById',
    );
    if (byId.length > 0) return byId;
  }
  // QBO GL rows carry the fully qualified name ("Parent:Child"); mappings may hold either form.
  const name = lookupKey(mapping.accountName);
  if (!name) return [];
  const childPattern = `%:${name.replace(/[\\%_]/g, '\\$&')}`;
  return withPrismaReconnectRetry(
    () => prisma.$queryRaw<GlFactRow[]>`
      SELECT g."transDate", g."signedAmount"::float8 AS "signedAmount", g."sourceTransaction", g."ref",
        g."description", g."sourcePlatform"
      FROM "GLTransactionFact" g
      WHERE g."companyId" = ${companyId}
        AND g."transDate" >= ${start}
        AND g."transDate" < ${endExclusive}
        AND (
          lower(regexp_replace(TRIM(COALESCE(g."accountName", '')), '\\s+', ' ', 'g')) = ${name}
          OR lower(regexp_replace(TRIM(COALESCE(g."accountName", '')), '\\s+', ' ', 'g')) LIKE ${childPattern}
        )
      ORDER BY g."transDate" DESC
      LIMIT ${MAX_TRANSACTIONS + 1}
    `,
    'sde-account-transactions.glFactsByName',
  );
}

/**
 * Ledger postings behind one mapped account for the 12 months ending `asOfMonth`.
 * Reads GLTransactionFact (ERP and QuickBooks Online GL sync) or, for QuickBooks
 * Desktop, the saved General Ledger Detail report pages. Sources that only store
 * monthly account totals report `available: false` with a reason.
 */
export async function loadAccountTransactions(
  companyId: string,
  mappingId: string,
  asOfMonth: string,
): Promise<AccountTransactionsResult | null> {
  const mapping = await withPrismaReconnectRetry(
    () => prisma.accountMapping.findFirst({
      where: { id: mappingId, companyId },
      select: { id: true, accountId: true, accountCode: true, accountName: true },
    }),
    'sde-account-transactions.mapping',
  );
  if (!mapping) return null;

  const company = await withPrismaReconnectRetry(
    () => prisma.company.findUnique({ where: { id: companyId }, select: { accountingSystem: true } }),
    'sde-account-transactions.company',
  );
  const accountingSystem = String(company?.accountingSystem || '').trim().toUpperCase();
  const { start, end } = ltmWindow(asOfMonth);
  const base = {
    mappingId: mapping.id,
    accountName: mapping.accountName,
    window: { start: ymd(start), end: ymd(end) },
  };

  if (accountingSystem === 'QUICKBOOKS_DESKTOP' || accountingSystem === 'QUICKBOOKS_ENTERPRISE') {
    const wanted = lookupKey(mapping.accountName);
    const rows = (await loadQbdGeneralLedgerDetailRows(companyId, ymd(start), ymd(end)))
      .filter((r) => lookupKey(r.account) === wanted)
      .sort((a, b) => (a.txnDate < b.txnDate ? 1 : a.txnDate > b.txnDate ? -1 : 0));
    if (rows.length > 0) {
      const truncated = rows.length > MAX_TRANSACTIONS;
      const oriented = orientToAccount(
        rows.slice(0, MAX_TRANSACTIONS).map((r) => ({
          date: r.txnDate,
          type: r.txnType,
          num: r.num,
          name: r.name,
          memo: r.memo,
          amount: r.amount,
        })),
      );
      return { ...base, available: true, source: 'qbd_general_ledger', reason: null, transactions: oriented.rows, total: oriented.total, truncated };
    }
  }

  const glRows = await loadGlFactRows(companyId, mapping, start, end);
  if (glRows.length > 0) {
    const truncated = glRows.length > MAX_TRANSACTIONS;
    const oriented = orientToAccount(
      glRows.slice(0, MAX_TRANSACTIONS).map((r) => {
        const description = String(r.description || '').trim();
        // The QBO GL sync stores "name - memo" in one column.
        const qboSplit = r.sourcePlatform === 'QUICKBOOKS_ONLINE' ? description.split(' - ') : null;
        return {
          date: ymd(new Date(r.transDate)),
          type: String(r.sourceTransaction || '').trim(),
          num: String(r.ref || '').trim(),
          name: qboSplit ? qboSplit[0].trim() : description,
          memo: qboSplit ? qboSplit.slice(1).join(' - ').trim() : '',
          amount: Number(r.signedAmount) || 0,
        };
      }),
    );
    return { ...base, available: true, source: 'gl_transaction_fact', reason: null, transactions: oriented.rows, total: oriented.total, truncated };
  }

  let reason = 'No ledger transactions were found for this account in the last 12 months.';
  if (accountingSystem === 'QUICKBOOKS') {
    reason = 'QuickBooks Online general ledger detail has not been synced for this period yet, so only monthly account totals are available.';
  } else if (['CSV_FILE', 'XERO', 'SAGE'].includes(accountingSystem)) {
    reason = 'This company\u2019s financials were imported as monthly account totals, so there is no transaction detail.';
  }
  return { ...base, available: false, source: null, reason, transactions: [], total: 0, truncated: false };
}
