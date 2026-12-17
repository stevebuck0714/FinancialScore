import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { isOperationalDataTypeAllowed } from '@/lib/operations/operational-dashboard-access';
import { loadCsiShipmentMonthlyActuals } from '@/lib/infor-m3/csi-shipment-history';
import {
  emptyMonthQtyMap,
  forecastActualsExactKey,
  forecastActualsItemKey,
  forecastMonthIsEditable,
  FORECAST_MONTHS,
  monthQty,
  overlayInvoicedQtyActuals,
  overlayShippedActuals,
  normalizeAdjustedQtyMap,
  normalizeMonthQtyMap,
  type CsiShippedActuals,
  type CsiInvoicedRevenueActuals,
  type InvoiceLineSource,
  type MonthQtyMap,
  type ProductRevenueForecastLineInput,
} from '@/lib/operations/product-revenue-forecast';

let ensureTablesOnce: Promise<void> | null = null;

export async function ensureProductRevenueForecastTables(): Promise<void> {
  if (!ensureTablesOnce) {
    ensureTablesOnce = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductRevenueForecastSettings" (
          "companyId" TEXT NOT NULL,
          "year" INTEGER NOT NULL,
          "dataThru" TIMESTAMP(3),
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductRevenueForecastSettings_pkey" PRIMARY KEY ("companyId", "year")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductRevenueForecastLine" (
          "id" TEXT NOT NULL,
          "companyId" TEXT NOT NULL,
          "year" INTEGER NOT NULL,
          "customerId" TEXT NOT NULL,
          "customerName" TEXT NOT NULL,
          "customerGroup" TEXT,
          "customerPartNumber" TEXT NOT NULL DEFAULT '',
          "itemSku" TEXT NOT NULL,
          "team" TEXT,
          "csr" TEXT,
          "productionType" TEXT,
          "statusFlag" TEXT,
          "annualBaseQty" DOUBLE PRECISION,
          "forecastQty" JSONB NOT NULL DEFAULT '{}',
          "sgpForecastQty" JSONB NOT NULL DEFAULT '{}',
          "adjustedQty" JSONB NOT NULL DEFAULT '{}',
          "actualQty" JSONB NOT NULL DEFAULT '{}',
          "sortOrder" INTEGER NOT NULL DEFAULT 0,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductRevenueForecastLine_pkey" PRIMARY KEY ("id")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS "ProductRevenueForecastLine_companyId_year_customerId_itemSku_customerPartNumber_key"
          ON "ProductRevenueForecastLine"("companyId", "year", "customerId", "itemSku", "customerPartNumber")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductRevenueForecastLine_companyId_year_customerId_idx"
          ON "ProductRevenueForecastLine"("companyId", "year", "customerId")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductRevenueForecastLine_companyId_year_customerName_idx"
          ON "ProductRevenueForecastLine"("companyId", "year", "customerName")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductRevenueForecastLine_company_apr_part_lookup_idx"
          ON "ProductRevenueForecastLine"("companyId", UPPER(TRIM("itemSku")))
      `);
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "ProductRevenueForecastLine"
        ADD COLUMN IF NOT EXISTS "adjustedQty" JSONB NOT NULL DEFAULT '{}'::jsonb
      `);
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "ProductRevenueForecastLine"
        ADD COLUMN IF NOT EXISTS "sgpForecastQty" JSONB NOT NULL DEFAULT '{}'::jsonb
      `);
    })().catch((error) => {
      ensureTablesOnce = null;
      throw error;
    });
  }
  await ensureTablesOnce;
}

export async function assertProductsForecastAccess(companyId: string): Promise<NextResponse | null> {
  let authContext;
  try {
    authContext = await requireAuth();
  } catch {
    return NextResponse.json({ error: 'Unauthorized: Authentication required' }, { status: 401 });
  }

  const hasAccess = await validateCompanyAccess(companyId);
  if (!hasAccess) {
    await auditForbiddenAccess('OperationalData', companyId, 'READ:products');
    return NextResponse.json({ error: 'Forbidden: Access to this company denied' }, { status: 403 });
  }

  if (authContext.role !== 'USER') return null;

  const membership = await prisma.userCompanyAccess.findUnique({
    where: {
      userId_companyId: {
        userId: authContext.userId,
        companyId,
      },
    },
    select: {
      companyRole: true,
      sidebarAccess: true,
      operationalDashboardAccess: true,
      user: {
        select: {
          companyRole: true,
          sidebarAccess: true,
          operationalDashboardAccess: true,
        },
      },
    },
  });
  const legacyUser = membership
    ? null
    : await prisma.user.findUnique({
        where: { id: authContext.userId },
        select: {
          companyRole: true,
          sidebarAccess: true,
          operationalDashboardAccess: true,
        },
      });
  const companyRole = String(
    membership?.companyRole || membership?.user?.companyRole || legacyUser?.companyRole || ''
  ).toLowerCase();
  const sidebarAccess =
    membership?.sidebarAccess ?? membership?.user?.sidebarAccess ?? legacyUser?.sidebarAccess;
  const canAccessOperationalDashboard =
    companyRole === 'admin' ||
    !Array.isArray(sidebarAccess) ||
    sidebarAccess.includes('operational-dashboard');
  const operationalDashboardAccess =
    membership?.operationalDashboardAccess ??
    membership?.user?.operationalDashboardAccess ??
    legacyUser?.operationalDashboardAccess;

  if (!canAccessOperationalDashboard || !isOperationalDataTypeAllowed(operationalDashboardAccess, 'products')) {
    await auditForbiddenAccess('OperationalData', companyId, 'WRITE:products');
    return NextResponse.json(
      { error: 'Forbidden: Operational Dashboard page access denied' },
      { status: 403 }
    );
  }

  return null;
}

export function asForecastYear(value: unknown, fallback = new Date().getUTCFullYear()): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) return fallback;
  return parsed;
}

export function asOptionalIsoDay(value: unknown): Date | null {
  const text = String(value ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function asText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function newForecastId(): string {
  return `prf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function sqlValues(rowCount: number, columns: Array<{ jsonb?: boolean }>): string {
  const rows: string[] = [];
  let index = 1;
  for (let row = 0; row < rowCount; row += 1) {
    const cells = columns.map((column) => {
      const token = `$${index++}`;
      return column.jsonb ? `${token}::jsonb` : token;
    });
    rows.push(`(${cells.join(', ')})`);
  }
  return rows.join(', ');
}

function mergeLockedMonthQty(incoming: MonthQtyMap, existing: unknown, year: number): MonthQtyMap {
  const prior = normalizeMonthQtyMap(existing);
  const next = emptyMonthQtyMap();
  for (const month of FORECAST_MONTHS) {
    next[String(month)] = forecastMonthIsEditable(year, month)
      ? monthQty(incoming, month)
      : monthQty(prior, month);
  }
  return next;
}

export function serializeForecastLine(row: {
  id: string;
  customerId: string;
  customerName: string;
  customerGroup: string | null;
  customerPartNumber: string;
  itemSku: string;
  team: string | null;
  csr: string | null;
  productionType: string | null;
  statusFlag: string | null;
  annualBaseQty: number | null;
  forecastQty: Prisma.JsonValue;
  sgpForecastQty?: Prisma.JsonValue | null;
  adjustedQty?: Prisma.JsonValue | null;
  actualQty: Prisma.JsonValue;
  sortOrder: number;
}) {
  const forecastQty = normalizeMonthQtyMap(row.forecastQty);
  return {
    id: row.id,
    customerId: row.customerId,
    customerName: row.customerName,
    customerGroup: row.customerGroup || '',
    customerPartNumber: row.customerPartNumber || '',
    itemSku: row.itemSku,
    team: row.team || '',
    csr: row.csr || '',
    productionType: row.productionType || '',
    statusFlag: row.statusFlag || '',
    annualBaseQty: row.annualBaseQty,
    forecastQty,
    sgpForecastQty: normalizeAdjustedQtyMap(row.sgpForecastQty, forecastQty),
    adjustedQty: normalizeAdjustedQtyMap(row.adjustedQty, forecastQty),
    actualQty: normalizeMonthQtyMap(row.actualQty),
    sortOrder: row.sortOrder,
  };
}

export function normalizeForecastLineInput(
  raw: Partial<ProductRevenueForecastLineInput> & { id?: string },
  fallbackCustomer: { customerId: string; customerName: string },
  sortOrder: number
) {
  const itemSku = asText(raw.itemSku);
  const customerId = asText(raw.customerId) || fallbackCustomer.customerId;
  const customerName = asText(raw.customerName) || fallbackCustomer.customerName;
  const forecastQty = normalizeMonthQtyMap(raw.forecastQty);
  return {
    id: asText(raw.id),
    customerId,
    customerName,
    customerGroup: asText(raw.customerGroup) || null,
    customerPartNumber: asText(raw.customerPartNumber),
    itemSku,
    team: asText(raw.team) || null,
    csr: asText(raw.csr) || null,
    productionType: asText(raw.productionType) || null,
    statusFlag: asText(raw.statusFlag) || null,
    annualBaseQty: asNullableNumber(raw.annualBaseQty),
    forecastQty,
    sgpForecastQty: normalizeAdjustedQtyMap(raw.sgpForecastQty, forecastQty),
    adjustedQty: normalizeAdjustedQtyMap(raw.adjustedQty, forecastQty),
    actualQty: normalizeMonthQtyMap(raw.actualQty),
    sortOrder,
  };
}

export async function upsertForecastLines(params: {
  companyId: string;
  year: number;
  dataThru?: Date | null;
  replaceCustomer?: { customerId: string; customerName: string } | null;
  preserveLockedMonthQtys?: boolean;
  /** Signed-off SGP budget: keep stored SGP volume and base qty, new lines get none. */
  sgpLocked?: boolean;
  lines: ReturnType<typeof normalizeForecastLineInput>[];
}) {
  const { companyId, year, dataThru, replaceCustomer, preserveLockedMonthQtys, sgpLocked, lines } = params;
  const now = new Date();

  await prisma.productRevenueForecastSettings.upsert({
    where: { companyId_year: { companyId, year } },
    create: { companyId, year, dataThru: dataThru ?? null, updatedAt: now },
    update: dataThru === undefined ? { updatedAt: now } : { dataThru: dataThru ?? null, updatedAt: now },
  });

  const existingByKey = new Map<string, {
    id: string;
    annualBaseQty: number | null;
    forecastQty: Prisma.JsonValue;
    sgpForecastQty: Prisma.JsonValue | null;
    adjustedQty: Prisma.JsonValue | null;
  }>();
  if ((preserveLockedMonthQtys && replaceCustomer) || sgpLocked) {
    const existingRows = await prisma.$queryRaw<Array<{
      id: string;
      customerId: string;
      itemSku: string;
      customerPartNumber: string;
      annualBaseQty: number | null;
      forecastQty: Prisma.JsonValue;
      sgpForecastQty: Prisma.JsonValue | null;
      adjustedQty: Prisma.JsonValue | null;
    }>>`
      SELECT "id", "customerId", "itemSku", "customerPartNumber", "annualBaseQty",
             "forecastQty", "sgpForecastQty", "adjustedQty"
      FROM "ProductRevenueForecastLine"
      WHERE "companyId" = ${companyId}
        AND "year" = ${year}
        AND ${
          !replaceCustomer
            ? Prisma.sql`TRUE`
            : replaceCustomer.customerId
              ? Prisma.sql`"customerId" = ${replaceCustomer.customerId}`
              : Prisma.sql`"customerName" = ${replaceCustomer.customerName}`
        }
    `;
    for (const row of existingRows) {
      existingByKey.set(
        `${row.customerId}||${row.itemSku}||${row.customerPartNumber}`,
        {
          id: row.id,
          annualBaseQty: row.annualBaseQty,
          forecastQty: row.forecastQty,
          sgpForecastQty: row.sgpForecastQty,
          adjustedQty: row.adjustedQty,
        }
      );
    }
  }

  if (sgpLocked && replaceCustomer) {
    const incomingKeys = new Set(lines.map((line) => `${line.customerId}||${line.itemSku}||${line.customerPartNumber}`));
    const keepIdSet = new Set(lines.map((line) => line.id).filter(Boolean));
    for (const [key, row] of existingByKey) {
      if (incomingKeys.has(key) || keepIdSet.has(row.id)) continue;
      const sgpUnits = FORECAST_MONTHS.reduce(
        (sum, month) => sum + monthQty(normalizeMonthQtyMap(row.sgpForecastQty), month),
        0
      );
      if (sgpUnits !== 0 || (Number(row.annualBaseQty) || 0) !== 0) {
        throw new Error(
          `SGP budget for ${year} is locked — lines in the signed-off budget cannot be removed.`
        );
      }
    }
  }

  if (replaceCustomer) {
    const keepIds = lines.map((line) => line.id).filter((id) => id && !id.startsWith('tmp-'));
    await prisma.productRevenueForecastLine.deleteMany({
      where: {
        companyId,
        year,
        ...(replaceCustomer.customerId
          ? { customerId: replaceCustomer.customerId }
          : { customerName: replaceCustomer.customerName }),
        ...(keepIds.length ? { id: { notIn: keepIds } } : {}),
      },
    });
  }

  const unique = new Map<string, (typeof lines)[number]>();
  for (const line of lines) {
    if (!line.itemSku) continue;
    const key = `${line.customerId}||${line.itemSku}||${line.customerPartNumber}`;
    const existing = existingByKey.get(key);
    const merged =
      existing && preserveLockedMonthQtys
        ? {
            ...line,
            forecastQty: mergeLockedMonthQty(line.forecastQty, existing.forecastQty, year),
            // Empty stored SGP displays as the forecast, so closed months keep that, not zeros.
            sgpForecastQty: mergeLockedMonthQty(
              line.sgpForecastQty,
              normalizeAdjustedQtyMap(existing.sgpForecastQty, normalizeMonthQtyMap(existing.forecastQty)),
              year
            ),
            adjustedQty: mergeLockedMonthQty(line.adjustedQty, existing.adjustedQty, year),
          }
        : line;
    unique.set(
      key,
      sgpLocked
        ? {
            ...merged,
            sgpForecastQty: existing ? normalizeMonthQtyMap(existing.sgpForecastQty) : emptyMonthQtyMap(),
            annualBaseQty: existing ? existing.annualBaseQty : null,
          }
        : merged
    );
  }
  const rows = Array.from(unique.values());
  const columns = [
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    {},
    { jsonb: true },
    { jsonb: true },
    { jsonb: true },
    { jsonb: true },
    {},
    {},
    {},
  ];

  for (let offset = 0; offset < rows.length; offset += 80) {
    const chunk = rows.slice(offset, offset + 80);
    const params: unknown[] = [];
    for (const line of chunk) {
      params.push(
        line.id && !line.id.startsWith('tmp-') ? line.id : newForecastId(),
        companyId,
        year,
        line.customerId,
        line.customerName,
        line.customerGroup,
        line.customerPartNumber,
        line.itemSku,
        line.team,
        line.csr,
        line.productionType,
        line.statusFlag,
        line.annualBaseQty,
        JSON.stringify(line.forecastQty),
        JSON.stringify(line.sgpForecastQty),
        JSON.stringify(line.actualQty),
        JSON.stringify(line.adjustedQty),
        line.sortOrder,
        now,
        now
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO "ProductRevenueForecastLine" (
         "id", "companyId", "year", "customerId", "customerName", "customerGroup", "customerPartNumber",
         "itemSku", "team", "csr", "productionType", "statusFlag", "annualBaseQty", "forecastQty", "sgpForecastQty",
         "actualQty", "adjustedQty", "sortOrder", "createdAt", "updatedAt"
       ) VALUES ${sqlValues(chunk.length, columns)}
       ON CONFLICT ("companyId", "year", "customerId", "itemSku", "customerPartNumber") DO UPDATE SET
         "customerName" = EXCLUDED."customerName",
         "customerGroup" = COALESCE(EXCLUDED."customerGroup", "ProductRevenueForecastLine"."customerGroup"),
         "team" = EXCLUDED."team",
         "csr" = EXCLUDED."csr",
         "productionType" = EXCLUDED."productionType",
         "statusFlag" = EXCLUDED."statusFlag",
         "annualBaseQty" = EXCLUDED."annualBaseQty",
         "forecastQty" = EXCLUDED."forecastQty",
         "sgpForecastQty" = EXCLUDED."sgpForecastQty",
         "actualQty" = EXCLUDED."actualQty",
         "adjustedQty" = EXCLUDED."adjustedQty",
         "sortOrder" = EXCLUDED."sortOrder",
         "updatedAt" = EXCLUDED."updatedAt"`,
      ...params
    );
  }
}

export async function loadProductForecastLines(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}) {
  const { companyId, year, customerId, customerName } = params;
  const customerFilter = customerId
    ? Prisma.sql`"customerId" = ${customerId}`
    : customerName
      ? Prisma.sql`"customerName" = ${customerName}`
      : Prisma.sql`TRUE`;
  return prisma.$queryRaw<Array<{
    id: string;
    customerId: string;
    customerName: string;
    customerGroup: string | null;
    customerPartNumber: string;
    itemSku: string;
    team: string | null;
    csr: string | null;
    productionType: string | null;
    statusFlag: string | null;
    annualBaseQty: number | null;
    forecastQty: Prisma.JsonValue;
    sgpForecastQty: Prisma.JsonValue | null;
    adjustedQty: Prisma.JsonValue | null;
    actualQty: Prisma.JsonValue;
    sortOrder: number;
  }>>`
    SELECT "id", "customerId", "customerName", "customerGroup", "customerPartNumber",
           "itemSku", "team", "csr", "productionType", "statusFlag", "annualBaseQty",
           "forecastQty", "sgpForecastQty", "adjustedQty", "actualQty", "sortOrder"
    FROM "ProductRevenueForecastLine"
    WHERE "companyId" = ${companyId}
      AND "year" = ${year}
      AND ${customerFilter}
    ORDER BY "sortOrder" ASC, "itemSku" ASC
  `;
}

function snapshotCustomerMatchSql(customerId: string, customerName: string): Prisma.Sql {
  const id = customerId.trim();
  const name = customerName.trim();
  const stripped = id.replace(/^0+/, '') || id;
  const variants = new Set<string>();
  if (id) variants.add(id);
  if (stripped) variants.add(stripped);
  if (stripped && /^\d+$/.test(stripped)) {
    for (const width of [6, 7, 8, 9, 10]) {
      if (stripped.length <= width) variants.add(stripped.padStart(width, '0'));
    }
  }
  const idMatch = variants.size
    ? Prisma.sql`NULLIF(TRIM(COALESCE(s."customerId", '')), '') IN (${Prisma.join([...variants].map((value) => Prisma.sql`${value}`))})`
    : null;
  const nameMatch = name ? Prisma.sql`UPPER(TRIM(s."customerName")) = UPPER(${name})` : null;
  if (idMatch && nameMatch) return Prisma.sql`(${idMatch} OR ${nameMatch})`;
  if (idMatch) return idMatch;
  if (nameMatch) return nameMatch;
  return Prisma.sql`TRUE`;
}

function addShippedQty(map: Map<string, MonthQtyMap>, key: string, month: number, qty: number) {
  if (!key || month < 1 || month > 12 || !Number.isFinite(qty) || qty === 0) return;
  const current = map.get(key) || emptyMonthQtyMap();
  current[String(month)] = (Number(current[String(month)]) || 0) + qty;
  map.set(key, current);
}

async function queryCsiShippedDeltas(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
  qtySql: Prisma.Sql;
}): Promise<Array<{
  customerId: string | null;
  itemSku: string | null;
  itemId: string | null;
  customerPn: string | null;
  month: number | null;
  qty: number | null;
  asOf: Date | null;
}>> {
  const lookbackStart = new Date(Date.UTC(params.year - 1, 11, 1));
  const yearStart = new Date(Date.UTC(params.year, 0, 1));
  const nextYear = new Date(Date.UTC(params.year + 1, 0, 1));
  const customerMatch = snapshotCustomerMatchSql(params.customerId || '', params.customerName || '');
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('statement_timeout', '20000', true)`;
      return tx.$queryRaw<Array<{
        customerId: string | null;
        itemSku: string | null;
        itemId: string | null;
        customerPn: string | null;
        month: number | null;
        qty: number | null;
        asOf: Date | null;
      }>>(Prisma.sql`
        WITH month_end AS (
          SELECT DISTINCT ON (s."orderId", s."lineId", date_trunc('month', s."snapshotDate"))
            s."orderId",
            s."lineId",
            NULLIF(TRIM(COALESCE(s."customerId", '')), '') AS "customerId",
            NULLIF(TRIM(COALESCE(s."sku", '')), '') AS "itemSku",
            NULLIF(TRIM(COALESCE(s."itemId", s."itemName", '')), '') AS "itemId",
            -- Some deployed databases predate the customerPn column. Reading
            -- the row JSON preserves that optional key when present without
            -- failing the entire Infor actuals query when it is absent.
            NULLIF(TRIM(COALESCE(to_jsonb(s) ->> 'customerPn', '')), '') AS "customerPn",
            date_trunc('month', s."snapshotDate") AS month_start,
            ${params.qtySql} AS qty,
            s."snapshotDate" AS as_of
          FROM "CustomerOrderLineSnapshot" s
          WHERE s."companyId" = ${params.companyId}
            AND s."frequency" = 'daily'
            AND s."snapshotDate" >= ${lookbackStart}
            AND s."snapshotDate" < ${nextYear}
            AND ${customerMatch}
          ORDER BY s."orderId", s."lineId", date_trunc('month', s."snapshotDate"), s."snapshotDate" DESC
        ),
        deltas AS (
          SELECT
            "customerId",
            "itemSku",
            "itemId",
            "customerPn",
            month_start,
            EXTRACT(MONTH FROM month_start)::int AS month,
            GREATEST(qty - LAG(qty, 1, qty) OVER (PARTITION BY "orderId", "lineId" ORDER BY month_start), 0) AS delta,
            as_of
          FROM month_end
        )
        SELECT
          "customerId",
          "itemSku",
          "itemId",
          "customerPn",
          month,
          SUM(delta)::double precision AS qty,
          MAX(as_of) AS "asOf"
        FROM deltas
        WHERE month_start >= ${yearStart}
          AND month_start < ${nextYear}
          AND month BETWEEN 1 AND 12
        GROUP BY 1, 2, 3, 4, 5
      `);
    },
    { maxWait: 5000, timeout: 25000 }
  );
}

function replaceMonths(
  base: Map<string, MonthQtyMap>,
  replacement: Map<string, MonthQtyMap>,
  months: Set<number>
): Map<string, MonthQtyMap> {
  const merged = new Map<string, MonthQtyMap>();
  for (const [key, qty] of base) {
    const next = { ...qty };
    for (const month of months) delete next[String(month)];
    merged.set(key, next);
  }
  for (const [key, qty] of replacement) {
    const next = merged.get(key) || emptyMonthQtyMap();
    for (const month of months) {
      const value = Number(qty[String(month)]) || 0;
      if (value) next[String(month)] = value;
    }
    merged.set(key, next);
  }
  return merged;
}

/**
 * Shipped units per month. Months covered by SLCoShips pulls (finished months
 * and the current month to date) use those shipment records; other months use
 * month-end deltas of the daily SLCoitems snapshots.
 */
export async function loadCsiMonthlyShippedActuals(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}): Promise<CsiShippedActuals> {
  const [shipments, snapshots] = await Promise.all([
    loadCsiShipmentMonthlyActuals(params),
    loadCsiSnapshotShippedActuals(params),
  ]);
  if (shipments.months.size === 0) return snapshots;
  const asOf = [snapshots.ok ? snapshots.asOf : null, shipments.coveredThrough]
    .filter((value): value is string => Boolean(value))
    .sort()
    .pop() ?? null;
  return {
    ok: true,
    asOf,
    byExact: replaceMonths(snapshots.byExact, shipments.byExact, shipments.months),
    byItem: replaceMonths(snapshots.byItem, shipments.byItem, shipments.months),
  };
}

async function loadCsiSnapshotShippedActuals(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}): Promise<CsiShippedActuals> {
  const queries = [
    Prisma.sql`COALESCE(s."qtyShipped", 0)`,
    Prisma.sql`COALESCE(s."qtyInvoiced", 0)`,
  ];
  for (const qtySql of queries) {
    try {
      const rows = await queryCsiShippedDeltas({ ...params, qtySql });
      const byExact = new Map<string, MonthQtyMap>();
      const byItem = new Map<string, MonthQtyMap>();
      let asOf: string | null = null;
      for (const row of rows) {
        const month = Number(row.month || 0);
        const qty = Number(row.qty || 0);
        const customerId = String(row.customerId || '');
        const itemSku = String(row.itemSku || '');
        const itemId = String(row.itemId || '');
        const customerPn = String(row.customerPn || '');
        addShippedQty(byExact, forecastActualsExactKey(customerId, itemSku, customerPn), month, qty);
        addShippedQty(byItem, forecastActualsItemKey(customerId, itemSku), month, qty);
        if (itemId && itemId.toUpperCase() !== itemSku.toUpperCase()) {
          addShippedQty(byExact, forecastActualsExactKey(customerId, itemId, customerPn), month, qty);
          addShippedQty(byItem, forecastActualsItemKey(customerId, itemId), month, qty);
        }
        if (row.asOf) {
          const iso = new Date(row.asOf).toISOString().slice(0, 10);
          if (!asOf || iso > asOf) asOf = iso;
        }
      }
      return { ok: true, asOf, byExact, byItem };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/qtyShipped/i.test(message)) continue;
      console.error('[product-forecast] CSI shipped actuals failed', error);
      return { ok: false, asOf: null, byExact: new Map(), byItem: new Map() };
    }
  }
  return { ok: false, asOf: null, byExact: new Map(), byItem: new Map() };
}

export async function loadCsiMonthlyInvoicedRevenueActuals(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}): Promise<CsiInvoicedRevenueActuals> {
  return loadCsiMonthlyInvoiceLineActuals(params, Prisma.sql`"revenue"`, 'revenue');
}

/** Invoiced units from posted Infor invoice lines, keyed like the revenue actuals. */
export async function loadCsiMonthlyInvoicedQtyActuals(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}): Promise<CsiShippedActuals> {
  return loadCsiMonthlyInvoiceLineActuals(params, Prisma.sql`"quantity"`, 'quantity');
}

async function loadCsiMonthlyInvoiceLineActuals(
  params: {
    companyId: string;
    year: number;
    customerId?: string;
    customerName?: string;
  },
  measureSql: Prisma.Sql,
  measureLabel: string
): Promise<CsiShippedActuals> {
  try {
    const start = new Date(Date.UTC(params.year, 0, 1));
    const end = new Date(Date.UTC(params.year + 1, 0, 1));
    const rows = await prisma.$queryRaw<Array<{
      customerId: string | null;
      customerName: string | null;
      itemSku: string | null;
      customerPn: string | null;
      month: number | null;
      qty: number | null;
      revenue: number | null;
      asOf: Date | null;
    }>>(Prisma.sql`
      SELECT
        "customerId",
        MAX("customerName") AS "customerName",
        "itemSku",
        "customerPartNumber" AS "customerPn",
        EXTRACT(MONTH FROM "invoiceDate")::int AS month,
        SUM(${measureSql})::double precision AS qty,
        SUM("revenue")::double precision AS revenue,
        MAX("invoiceDate") AS "asOf"
      FROM "ProductInvoiceLineFact"
      WHERE "companyId" = ${params.companyId}
        AND "invoiceDate" >= ${start}
        AND "invoiceDate" < ${end}
      GROUP BY 1, 3, 4, 5
    `);
    if (rows.length === 0) return { ok: false, asOf: null, byExact: new Map(), byItem: new Map() };
    const byExact = new Map<string, MonthQtyMap>();
    const byItem = new Map<string, MonthQtyMap>();
    const sources = new Map<string, InvoiceLineSource>();
    const revenueByExact = new Map<string, MonthQtyMap>();
    const revenueByItem = new Map<string, MonthQtyMap>();
    let asOf: string | null = null;
    for (const row of rows) {
      const month = Number(row.month || 0);
      const amount = Number(row.qty || 0);
      const revenue = Number(row.revenue || 0);
      const customerId = String(row.customerId || '');
      const itemSku = String(row.itemSku || '');
      const customerPn = String(row.customerPn || '');
      const exactKey = forecastActualsExactKey(customerId, itemSku, customerPn);
      const itemKey = forecastActualsItemKey(customerId, itemSku);
      addShippedQty(byExact, exactKey, month, amount);
      addShippedQty(byItem, itemKey, month, amount);
      addShippedQty(revenueByExact, exactKey, month, revenue);
      addShippedQty(revenueByItem, itemKey, month, revenue);
      if (itemSku) {
        const source = sources.get(exactKey) || {
          customerId,
          customerName: String(row.customerName || ''),
          itemSku,
          customerPartNumber: customerPn,
          qty: emptyMonthQtyMap(),
          revenue: emptyMonthQtyMap(),
        };
        if (month >= 1 && month <= 12) {
          source.qty[String(month)] = (Number(source.qty[String(month)]) || 0) + amount;
          source.revenue[String(month)] = (Number(source.revenue[String(month)]) || 0) + revenue;
        }
        sources.set(exactKey, source);
      }
      if (row.asOf) {
        const iso = new Date(row.asOf).toISOString().slice(0, 10);
        if (!asOf || iso > asOf) asOf = iso;
      }
    }
    return { ok: true, asOf, byExact, byItem, sources, revenueByExact, revenueByItem };
  } catch (error) {
    console.error(`[product-forecast] CSI invoiced ${measureLabel} actuals failed`, error);
    return { ok: false, asOf: null, byExact: new Map(), byItem: new Map() };
  }
}

export function withCsiShippedActuals<T extends {
  customerId: string;
  itemSku: string;
  customerPartNumber: string;
  actualQty: MonthQtyMap;
}>(lines: T[], actuals: CsiShippedActuals): T[] {
  return overlayShippedActuals(lines, actuals);
}

export type ProductActualQty = {
  source: 'invoiced' | 'shipped';
  actuals: CsiShippedActuals;
};

/**
 * Actual units come from posted Infor invoice lines. Order-line shipment
 * snapshots are only used for companies with no invoice lines for the year.
 */
export async function loadProductActualQty(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
}): Promise<ProductActualQty> {
  const invoiced = await loadCsiMonthlyInvoicedQtyActuals(params);
  if (invoiced.ok) return { source: 'invoiced', actuals: invoiced };
  return { source: 'shipped', actuals: await loadCsiMonthlyShippedActuals(params) };
}

export function withProductActualQty<T extends {
  customerId: string;
  itemSku: string;
  customerPartNumber: string;
  actualQty: MonthQtyMap;
}>(lines: T[], actualQty: ProductActualQty): T[] {
  return actualQty.source === 'invoiced'
    ? overlayInvoicedQtyActuals(lines, actualQty.actuals)
    : overlayShippedActuals(lines, actualQty.actuals);
}
