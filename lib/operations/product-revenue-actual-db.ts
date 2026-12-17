import prisma from '@/lib/prisma';
import { loadCustomerGroups, withCustomerGroups } from '@/lib/operations/customer-groups';
import { isExcludedProductCustomer, isNonProductItem } from '@/lib/operations/company-specific-reports';
import {
  FORECAST_MONTHS,
  actualsClosedThrough,
  emptyMonthQtyMap,
  monthQty,
  normalizeForecastCustomerId,
  normalizeMonthQtyMap,
  overlayInvoicedRevenueActuals,
  unmatchedInvoiceSources,
  type CsiShippedActuals,
  type InvoiceLineSource,
} from '@/lib/operations/product-revenue-forecast';
import {
  assertProductsForecastAccess,
  asForecastYear,
  asOptionalIsoDay,
  ensureProductRevenueForecastTables,
  loadProductActualQty,
  normalizeForecastLineInput,
  serializeForecastLine,
  upsertForecastLines,
  withProductActualQty,
} from '@/lib/operations/product-revenue-forecast-db';
import {
  latestProductCatalogSourceYear,
  listProductForecastCustomersWithCatalog,
  loadProductForecastLinesWithCatalog,
} from '@/lib/operations/product-catalog-carryforward';
import {
  adjustedEstimatedMonths,
  annualActualRevenue,
  annualAdjustedEstimatedDollars,
  annualEstimatedDollars,
  estimatedMonths,
  normalizeShippingDays,
  priceKey,
  revenueLineKey,
  sgpEstimatedDollars,
  summarizeRevenueLines,
  type JoinedRevenueLine,
  type ProductRevenueLineInput,
  type ProductRevenuePriceInput,
  type ShippingDay,
  type ParsedProductRevenueWorkbook,
} from '@/lib/operations/product-revenue-actual';
import { buildShippingCalendar } from '@/lib/operations/product-shipping-days';
import {
  applyMonthlyRevenueGoals,
  deriveMonthlyRevenueGoalsByYear,
  emptyGoalGrowthPct,
  emptyGoalUpdateSnapshot,
  emptyMonthlyRevenueGoals,
  hasGoalDashboardData,
  hasGoalGrowthPct,
  hasMonthlyRevenueGoals,
  mergeGoalUpdateSnapshots,
  MONTHLY_GOAL_YEARS,
  normalizeGoalGrowthPct,
  normalizeGoalUpdateSnapshot,
  normalizeMonthlyRevenueGoals,
  normalizePyramidSnapshot,
  sameMonthlyRevenueGoals,
  sgpVolumeBaseline,
  type GoalUpdateSnapshot,
  type InforGoalActuals,
  type MonthlyRevenueGoalGrowthPct,
  type MonthlyRevenueGoalMonth,
  type PyramidSnapshot,
  type SgpBaselineGoals,
} from '@/lib/operations/product-goal-update';

export { assertProductsForecastAccess, asForecastYear, asOptionalIsoDay };

let ensureTablesOnce: Promise<void> | null = null;

export async function ensureProductRevenueTables(): Promise<void> {
  if (!ensureTablesOnce) {
    ensureTablesOnce = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductRevenueSettings" (
          "companyId" TEXT NOT NULL,
          "year" INTEGER NOT NULL,
          "dataThru" TIMESTAMP(3),
          "shippingDays" JSONB NOT NULL DEFAULT '[]',
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductRevenueSettings_pkey" PRIMARY KEY ("companyId", "year")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductRevenueLine" (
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
          "actualRevenue" JSONB NOT NULL DEFAULT '{}',
          "sortOrder" INTEGER NOT NULL DEFAULT 0,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductRevenueLine_pkey" PRIMARY KEY ("id")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS "ProductRevenueLine_company_year_customer_item_part_key"
          ON "ProductRevenueLine"("companyId", "year", "customerId", "itemSku", "customerPartNumber")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductRevenueLine_companyId_year_customerId_idx"
          ON "ProductRevenueLine"("companyId", "year", "customerId")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductRevenuePrice" (
          "id" TEXT NOT NULL,
          "companyId" TEXT NOT NULL,
          "year" INTEGER NOT NULL,
          "customerGroup" TEXT NOT NULL DEFAULT '',
          "itemSku" TEXT NOT NULL,
          "contractPrice" DOUBLE PRECISION,
          "sgpPrice" DOUBLE PRECISION,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductRevenuePrice_pkey" PRIMARY KEY ("id")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS "ProductRevenuePrice_company_year_group_item_key"
          ON "ProductRevenuePrice"("companyId", "year", "customerGroup", "itemSku")
      `);
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "ProductRevenuePrice"
        ADD COLUMN IF NOT EXISTS "contractPriceSource" TEXT,
        ADD COLUMN IF NOT EXISTS "contractPriceAsOf" TIMESTAMP(3)
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductGoalUpdate" (
          "companyId" TEXT NOT NULL,
          "year" INTEGER NOT NULL,
          "dataThru" TIMESTAMP(3),
          "goalUpdate" JSONB NOT NULL DEFAULT '{}',
          "pyramid" JSONB NOT NULL DEFAULT '{}',
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductGoalUpdate_pkey" PRIMARY KEY ("companyId", "year")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "ProductInvoiceLineFact" (
          "id" TEXT NOT NULL,
          "companyId" TEXT NOT NULL,
          "invoiceNo" TEXT NOT NULL,
          "invoiceSequence" TEXT NOT NULL DEFAULT '',
          "orderId" TEXT NOT NULL DEFAULT '',
          "orderLineId" TEXT NOT NULL DEFAULT '',
          "sourceLineKey" TEXT NOT NULL DEFAULT '',
          "invoiceDate" TIMESTAMP(3) NOT NULL,
          "customerId" TEXT,
          "customerName" TEXT NOT NULL DEFAULT '',
          "customerPartNumber" TEXT NOT NULL DEFAULT '',
          "itemSku" TEXT NOT NULL,
          "quantity" DOUBLE PRECISION NOT NULL DEFAULT 0,
          "revenue" DOUBLE PRECISION NOT NULL,
          "sourceProgram" TEXT NOT NULL DEFAULT 'SLInvItems',
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "ProductInvoiceLineFact_pkey" PRIMARY KEY ("id")
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS "ProductInvoiceLineFact_source_key"
          ON "ProductInvoiceLineFact"(
            "companyId", "invoiceNo", "invoiceSequence", "orderId", "orderLineId", "itemSku", "sourceLineKey"
          )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductInvoiceLineFact_company_invoiceDate_idx"
          ON "ProductInvoiceLineFact"("companyId", "invoiceDate")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductInvoiceLineFact_company_customer_item_idx"
          ON "ProductInvoiceLineFact"("companyId", "customerId", "itemSku")
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "ProductInvoiceLineFact_company_apr_part_lookup_idx"
          ON "ProductInvoiceLineFact"("companyId", UPPER(TRIM("itemSku")))
      `);
      await ensureProductRevenueForecastTables();
    })().catch((error) => {
      ensureTablesOnce = null;
      throw error;
    });
  }
  await ensureTablesOnce;
}

function asText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function newId(): string {
  return `prv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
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

type RevenueLineRow = {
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
  actualRevenue: unknown;
  sortOrder: number;
};

type RevenuePriceRow = {
  customerGroup: string;
  itemSku: string;
  contractPrice: number | null;
  sgpPrice: number | null;
};

type RevenueSettingsRow = {
  dataThru: Date | null;
  shippingDays: unknown;
};

export function normalizeRevenueLineInput(
  raw: Partial<ProductRevenueLineInput> & { id?: string },
  fallbackCustomer: { customerId: string; customerName: string },
  sortOrder: number
) {
  const itemSku = asText(raw.itemSku);
  const customerId = asText(raw.customerId) || fallbackCustomer.customerId;
  const customerName = asText(raw.customerName) || fallbackCustomer.customerName;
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
    actualRevenue: normalizeMonthQtyMap(raw.actualRevenue),
    sortOrder,
  };
}

export async function upsertRevenueSettings(params: {
  companyId: string;
  year: number;
  dataThru?: Date | null;
  shippingDays?: ShippingDay[] | null;
}) {
  const { companyId, year, dataThru, shippingDays } = params;
  const now = new Date();
  const nextShipping = shippingDays ? normalizeShippingDays(shippingDays) : null;
  const existing = await prisma.$queryRawUnsafe<RevenueSettingsRow[]>(
    `SELECT "dataThru", "shippingDays" FROM "ProductRevenueSettings" WHERE "companyId" = $1 AND "year" = $2 LIMIT 1`,
    companyId,
    year
  );
  const shippingJson = JSON.stringify(nextShipping || normalizeShippingDays(existing[0]?.shippingDays));
  const nextDataThru = dataThru === undefined ? existing[0]?.dataThru ?? null : dataThru;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "ProductRevenueSettings" ("companyId", "year", "dataThru", "shippingDays", "updatedAt")
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT ("companyId", "year") DO UPDATE SET
       "dataThru" = EXCLUDED."dataThru",
       "shippingDays" = EXCLUDED."shippingDays",
       "updatedAt" = EXCLUDED."updatedAt"`,
    companyId,
    year,
    nextDataThru,
    shippingJson,
    now
  );
}

export async function upsertRevenueLines(params: {
  companyId: string;
  year: number;
  dataThru?: Date | null;
  replaceCustomer?: { customerId: string; customerName: string } | null;
  lines: ReturnType<typeof normalizeRevenueLineInput>[];
}) {
  const { companyId, year, dataThru, replaceCustomer, lines } = params;
  const now = new Date();
  await upsertRevenueSettings({ companyId, year, dataThru });

  if (replaceCustomer) {
    const keepIds = lines.map((line) => line.id).filter((id) => id && !id.startsWith('tmp-'));
    if (keepIds.length) {
      const placeholders = keepIds.map((_, index) => `$${index + 4}`).join(', ');
      await prisma.$executeRawUnsafe(
        `DELETE FROM "ProductRevenueLine"
         WHERE "companyId" = $1 AND "year" = $2
           AND (${replaceCustomer.customerId ? `"customerId" = $3` : `"customerName" = $3`})
           AND "id" NOT IN (${placeholders})`,
        companyId,
        year,
        replaceCustomer.customerId || replaceCustomer.customerName,
        ...keepIds
      );
    } else {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "ProductRevenueLine"
         WHERE "companyId" = $1 AND "year" = $2
           AND (${replaceCustomer.customerId ? `"customerId" = $3` : `"customerName" = $3`})`,
        companyId,
        year,
        replaceCustomer.customerId || replaceCustomer.customerName
      );
    }
  }

  const unique = new Map<string, (typeof lines)[number]>();
  for (const line of lines) {
    if (!line.itemSku) continue;
    unique.set(`${line.customerId}||${line.itemSku}||${line.customerPartNumber}`, line);
  }
  const rows = Array.from(unique.values());
  const columns = [{}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, { jsonb: true }, {}, {}, {}];

  for (let offset = 0; offset < rows.length; offset += 80) {
    const chunk = rows.slice(offset, offset + 80);
    const params: unknown[] = [];
    for (const line of chunk) {
      params.push(
        line.id && !line.id.startsWith('tmp-') ? line.id : newId(),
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
        JSON.stringify(line.actualRevenue),
        line.sortOrder,
        now,
        now
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO "ProductRevenueLine" (
         "id", "companyId", "year", "customerId", "customerName", "customerGroup", "customerPartNumber",
         "itemSku", "team", "csr", "productionType", "statusFlag", "actualRevenue", "sortOrder", "createdAt", "updatedAt"
       ) VALUES ${sqlValues(chunk.length, columns)}
       ON CONFLICT ("companyId", "year", "customerId", "itemSku", "customerPartNumber") DO UPDATE SET
         "customerName" = EXCLUDED."customerName",
         "customerGroup" = COALESCE(EXCLUDED."customerGroup", "ProductRevenueLine"."customerGroup"),
         "team" = EXCLUDED."team",
         "csr" = EXCLUDED."csr",
         "productionType" = EXCLUDED."productionType",
         "statusFlag" = EXCLUDED."statusFlag",
         "actualRevenue" = EXCLUDED."actualRevenue",
         "sortOrder" = EXCLUDED."sortOrder",
         "updatedAt" = EXCLUDED."updatedAt"`,
      ...params
    );
  }
}

export async function upsertRevenuePrices(params: {
  companyId: string;
  year: number;
  prices: ProductRevenuePriceInput[];
  /** Signed-off SGP budget: keep stored SGP prices, new prices get none. */
  sgpLocked?: boolean;
}) {
  const { companyId, year, prices, sgpLocked } = params;
  const now = new Date();
  const unique = new Map<string, ProductRevenuePriceInput>();
  for (const price of prices) {
    const itemSku = asText(price.itemSku);
    const customerGroup = asText(price.customerGroup);
    if (!itemSku) continue;
    unique.set(`${customerGroup}||${itemSku}`, {
      ...price,
      customerGroup,
      itemSku,
    });
  }
  const rows = Array.from(unique.values());
  const columns = [{}, {}, {}, {}, {}, {}, {}, {}, {}];

  for (let offset = 0; offset < rows.length; offset += 80) {
    const chunk = rows.slice(offset, offset + 80);
    const params: unknown[] = [];
    for (const price of chunk) {
      params.push(
        newId(),
        companyId,
        year,
        price.customerGroup,
        price.itemSku,
        price.contractPrice,
        sgpLocked ? null : price.sgpPrice,
        now,
        now
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO "ProductRevenuePrice" (
         "id", "companyId", "year", "customerGroup", "itemSku", "contractPrice", "sgpPrice", "createdAt", "updatedAt"
       ) VALUES ${sqlValues(chunk.length, columns)}
       ON CONFLICT ("companyId", "year", "customerGroup", "itemSku") DO UPDATE SET
         "contractPrice" = CASE
           WHEN "ProductRevenuePrice"."contractPriceSource" = 'INFOR' THEN "ProductRevenuePrice"."contractPrice"
           ELSE COALESCE(EXCLUDED."contractPrice", "ProductRevenuePrice"."contractPrice")
         END,
         "sgpPrice" = COALESCE(EXCLUDED."sgpPrice", "ProductRevenuePrice"."sgpPrice"),
         "updatedAt" = EXCLUDED."updatedAt"`,
      ...params
    );
  }
}

const MAX_IMPORT_ROWS = 20000;

function asImportedIsoDay(value: unknown): string | null {
  const text = String(value ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function asImportedYear(value: unknown, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) return fallback;
  return parsed;
}

function asImportedNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function workbookFromImportPayload(raw: unknown, fallbackYear: number): ParsedProductRevenueWorkbook {
  const parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rowsIn = Array.isArray(parsed.rows) ? parsed.rows : [];
  const pricesIn = Array.isArray(parsed.prices) ? parsed.prices : [];
  const forecastRaw =
    parsed.forecast && typeof parsed.forecast === 'object'
      ? (parsed.forecast as Record<string, unknown>)
      : null;
  const forecastRowsIn = Array.isArray(forecastRaw?.rows) ? forecastRaw.rows : [];
  const goalUpdate = normalizeGoalUpdateSnapshot(parsed.goalUpdate);
  const pyramid = normalizePyramidSnapshot(parsed.pyramid);
  if (rowsIn.length > MAX_IMPORT_ROWS || forecastRowsIn.length > MAX_IMPORT_ROWS || pricesIn.length > MAX_IMPORT_ROWS) {
    throw new Error('Workbook has too many rows to import.');
  }
  if (!rowsIn.length && !forecastRowsIn.length && !hasGoalDashboardData(goalUpdate, pyramid)) {
    throw new Error('No revenue, forecast, or Goal Update data found in the workbook.');
  }

  const dataThru = asImportedIsoDay(parsed.dataThru) || asImportedIsoDay(forecastRaw?.dataThru);
  const year = asImportedYear(parsed.year, fallbackYear);
  const forecastYear = asImportedYear(forecastRaw?.year, year);
  const forecastDataThru = asImportedIsoDay(forecastRaw?.dataThru) || dataThru;

  return {
    sheetName: asText(parsed.sheetName) || 'Revenue Current Year',
    year,
    dataThru,
    rows: rowsIn.map((row, index) => {
      const item = row && typeof row === 'object' ? (row as Partial<ProductRevenueLineInput>) : {};
      return normalizeRevenueLineInput(
        item,
        { customerId: asText(item.customerId), customerName: asText(item.customerName) },
        index
      );
    }),
    prices: pricesIn
      .map((row) => {
        const item = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
        return {
          customerGroup: asText(item.customerGroup),
          itemSku: asText(item.itemSku),
          contractPrice: asImportedNumber(item.contractPrice),
          sgpPrice: asImportedNumber(item.sgpPrice),
        };
      })
      .filter((row) => row.itemSku),
    shippingDays: [],
    forecast: forecastRowsIn.length
      ? {
          sheetName: asText(forecastRaw?.sheetName) || 'Forecasts Current Year',
          year: forecastYear,
          dataThru: forecastDataThru,
          rows: forecastRowsIn.map((row, index) => {
            const item = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
            return normalizeForecastLineInput(
              item,
              { customerId: asText(item.customerId), customerName: asText(item.customerName) },
              index
            );
          }),
        }
      : null,
    goalUpdate,
    pyramid,
  };
}

type ProductGoalUpdateRow = {
  dataThru: Date | null;
  goalUpdate: unknown;
  pyramid: unknown;
};

export async function upsertProductGoalUpdate(params: {
  companyId: string;
  year: number;
  dataThru: Date | null;
  goalUpdate: GoalUpdateSnapshot | null;
  pyramid: PyramidSnapshot | null;
  preserveDataThru?: boolean;
  force?: boolean;
}) {
  if (!params.force && !hasGoalDashboardData(params.goalUpdate, params.pyramid)) return;
  await prisma.$executeRawUnsafe(
    `INSERT INTO "ProductGoalUpdate" ("companyId", "year", "dataThru", "goalUpdate", "pyramid", "updatedAt")
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
     ON CONFLICT ("companyId", "year") DO UPDATE SET
       "dataThru" = CASE
         WHEN $7::boolean THEN COALESCE(EXCLUDED."dataThru", "ProductGoalUpdate"."dataThru")
         ELSE EXCLUDED."dataThru"
       END,
       "goalUpdate" = EXCLUDED."goalUpdate",
       "pyramid" = CASE
         WHEN $7::boolean AND EXCLUDED."pyramid" = '{}'::jsonb THEN "ProductGoalUpdate"."pyramid"
         ELSE EXCLUDED."pyramid"
       END,
       "updatedAt" = EXCLUDED."updatedAt"`,
    params.companyId,
    params.year,
    params.dataThru,
    JSON.stringify(params.goalUpdate || {}),
    JSON.stringify(params.pyramid || {}),
    new Date(),
    Boolean(params.preserveDataThru)
  );
}

export async function loadProductGoalUpdateRaw(params: {
  companyId: string;
  year: number;
}): Promise<{
  year: number;
  dataThru: string | null;
  goalUpdate: GoalUpdateSnapshot | null;
  pyramid: PyramidSnapshot | null;
}> {
  const rows = await prisma.$queryRawUnsafe<ProductGoalUpdateRow[]>(
    `SELECT "dataThru", "goalUpdate", "pyramid"
     FROM "ProductGoalUpdate"
     WHERE "companyId" = $1 AND "year" = $2
     LIMIT 1`,
    params.companyId,
    params.year
  );
  const row = rows[0];
  const dataThru = row?.dataThru ? new Date(row.dataThru).toISOString().slice(0, 10) : null;
  return {
    year: params.year,
    dataThru: Number.isNaN(Date.parse(dataThru || '')) ? null : dataThru,
    goalUpdate: normalizeGoalUpdateSnapshot(row?.goalUpdate),
    pyramid: normalizePyramidSnapshot(row?.pyramid),
  };
}

/**
 * Goal actuals are the Monthly Revenue page's actuals summed: Infor actual units
 * and their dollars for every line, through the last closed month. Null when no
 * month of the year is closed.
 */
export async function loadInforGoalActuals(params: {
  companyId: string;
  year: number;
}): Promise<InforGoalActuals | null> {
  const dataset = await loadRevenueDataset({ companyId: params.companyId, year: params.year, includeAllLines: true });
  const dataThru = dataset.dataThru;
  if (!dataThru) return null;
  const revenueByMonth = FORECAST_MONTHS.map((month) => dataset.totals.months[month].ytd);
  const quantityByMonth = FORECAST_MONTHS.map((month) =>
    dataset.lines.reduce((sum, line) => sum + monthQty(line.actualQty, month), 0)
  );
  return { throughMonth: Number(dataThru.slice(5, 7)), dataThru, revenueByMonth, quantityByMonth };
}

export async function loadProductGoalUpdate(params: {
  companyId: string;
  year: number;
}): Promise<{
  year: number;
  dataThru: string | null;
  goalUpdate: GoalUpdateSnapshot | null;
  pyramid: PyramidSnapshot | null;
  monthlyRevenueGoals: MonthlyRevenueGoalMonth[];
}> {
  const [raw, inforActuals] = await Promise.all([
    loadProductGoalUpdateRaw(params),
    loadInforGoalActuals(params).catch((error) => {
      console.error('[product-goals] Infor actuals failed', error);
      return null;
    }),
  ]);
  const applied = applyMonthlyRevenueGoals({
    goalUpdate: raw.goalUpdate,
    pyramid: raw.pyramid,
    year: params.year,
    dataThru: raw.dataThru,
    inforActuals,
  });
  return {
    year: raw.year,
    dataThru: inforActuals?.dataThru ?? raw.dataThru,
    goalUpdate: applied.goalUpdate,
    pyramid: applied.pyramid,
    monthlyRevenueGoals: applied.goalUpdate?.monthlyRevenueGoals || emptyGoalUpdateSnapshot(params.year).monthlyRevenueGoals,
  };
}

export async function saveProductMonthlyRevenueGoals(params: {
  companyId: string;
  year: number;
  months: unknown;
  /** Omit any of these to keep the stored value. */
  growthPct?: unknown;
  volumeMonths?: unknown;
  volumeGrowthPct?: unknown;
}): Promise<{
  year: number;
  dataThru: string | null;
  goalUpdate: GoalUpdateSnapshot | null;
  pyramid: PyramidSnapshot | null;
  monthlyRevenueGoals: MonthlyRevenueGoalMonth[];
}> {
  const existing = await loadProductGoalUpdateRaw(params);
  const monthlyRevenueGoals = normalizeMonthlyRevenueGoals(params.months);
  const base = existing.goalUpdate || emptyGoalUpdateSnapshot(params.year);
  const goalGrowthPct =
    params.growthPct === undefined ? base.goalGrowthPct : normalizeGoalGrowthPct(params.growthPct);
  const monthlyVolumeGoals =
    params.volumeMonths === undefined ? base.monthlyVolumeGoals : normalizeMonthlyRevenueGoals(params.volumeMonths);
  const volumeGoalGrowthPct =
    params.volumeGrowthPct === undefined
      ? base.volumeGoalGrowthPct
      : normalizeGoalGrowthPct(params.volumeGrowthPct);
  const {
    goalGrowthPct: _previousPct,
    monthlyVolumeGoals: _previousVolume,
    volumeGoalGrowthPct: _previousVolumePct,
    ...baseWithoutOptional
  } = base;
  const goalUpdate: GoalUpdateSnapshot = {
    ...baseWithoutOptional,
    year: base.year || params.year,
    monthlyRevenueGoals,
    ...(hasGoalGrowthPct(goalGrowthPct) ? { goalGrowthPct } : {}),
    ...(hasMonthlyRevenueGoals(monthlyVolumeGoals) ? { monthlyVolumeGoals } : {}),
    ...(hasGoalGrowthPct(volumeGoalGrowthPct) ? { volumeGoalGrowthPct } : {}),
  };
  await upsertProductGoalUpdate({
    companyId: params.companyId,
    year: params.year,
    dataThru: existing.dataThru ? new Date(`${existing.dataThru}T00:00:00.000Z`) : null,
    goalUpdate,
    pyramid: existing.pyramid,
    preserveDataThru: true,
    force: true,
  });
  return loadProductGoalUpdate(params);
}

export function parseForecastYears(value: unknown): number[] {
  const texts = Array.isArray(value)
    ? value
    : String(value ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
  const years = texts
    .map((item) => Number(item))
    .filter((year) => Number.isInteger(year) && year >= 2000 && year <= 2100);
  return [...new Set(years)].sort((a, b) => a - b);
}

export type ProductMonthlyGoalsByYear = {
  monthlyGoalsByYear: Record<number, MonthlyRevenueGoalMonth[]>;
  goalGrowthPctByYear: Record<number, MonthlyRevenueGoalGrowthPct>;
  monthlyVolumeGoalsByYear: Record<number, MonthlyRevenueGoalMonth[]>;
  volumeGoalGrowthPctByYear: Record<number, MonthlyRevenueGoalGrowthPct>;
};

export async function loadProductMonthlyGoalsByYear(params: {
  companyId: string;
  years: number[];
}): Promise<ProductMonthlyGoalsByYear> {
  const snapshots = await Promise.all(
    params.years.map((year) => loadProductGoalUpdateRaw({ companyId: params.companyId, year }))
  );
  const byYear = <T,>(pick: (goalUpdate: GoalUpdateSnapshot | null) => T) =>
    Object.fromEntries(snapshots.map((snapshot) => [snapshot.year, pick(snapshot.goalUpdate)])) as Record<number, T>;
  return {
    monthlyGoalsByYear: byYear((goals) => goals?.monthlyRevenueGoals || emptyMonthlyRevenueGoals()),
    goalGrowthPctByYear: byYear((goals) => goals?.goalGrowthPct || emptyGoalGrowthPct()),
    monthlyVolumeGoalsByYear: byYear((goals) => goals?.monthlyVolumeGoals || emptyMonthlyRevenueGoals()),
    volumeGoalGrowthPctByYear: byYear((goals) => goals?.volumeGoalGrowthPct || emptyGoalGrowthPct()),
  };
}

function readPctByYear(
  yearNumbers: number[],
  incoming: Record<string, unknown> | null | undefined,
  stored: Record<number, MonthlyRevenueGoalGrowthPct> | undefined
): Record<number, MonthlyRevenueGoalGrowthPct> {
  return Object.fromEntries(
    yearNumbers.map((year) => [
      year,
      incoming ? normalizeGoalGrowthPct(incoming[String(year)]) : stored?.[year] || emptyGoalGrowthPct(),
    ])
  );
}

/**
 * Saves typed goals and growth percentages for dollars and volume, storing
 * derived columns (SGP Baseline, percentage growth) as their computed monthly
 * values so Goal Update and Pyramid read them like typed goals.
 */
export async function saveProductMonthlyRevenueGoalsByYear(params: {
  companyId: string;
  years: Record<string, unknown>;
  growthPctByYear?: Record<string, unknown> | null;
  volumeYears?: Record<string, unknown> | null;
  volumeGrowthPctByYear?: Record<string, unknown> | null;
  sgpBaseline: SgpBaselineGoals | null;
}): Promise<ProductMonthlyGoalsByYear> {
  const yearNumbers = parseForecastYears(Object.keys(params.years));
  const stored =
    params.growthPctByYear && params.volumeYears && params.volumeGrowthPctByYear
      ? null
      : await loadProductMonthlyGoalsByYear({ companyId: params.companyId, years: yearNumbers });
  const growthPctByYear = readPctByYear(yearNumbers, params.growthPctByYear, stored?.goalGrowthPctByYear);
  const volumeGrowthPctByYear = readPctByYear(
    yearNumbers,
    params.volumeGrowthPctByYear,
    stored?.volumeGoalGrowthPctByYear
  );
  const derived = deriveMonthlyRevenueGoalsByYear({
    monthsByYear: Object.fromEntries(
      yearNumbers.map((year) => [year, normalizeMonthlyRevenueGoals(params.years[String(year)])])
    ),
    growthPctByYear,
    sgpBaseline: params.sgpBaseline,
  });
  const derivedVolume = deriveMonthlyRevenueGoalsByYear({
    monthsByYear: Object.fromEntries(
      yearNumbers.map((year) => [
        year,
        params.volumeYears
          ? normalizeMonthlyRevenueGoals(params.volumeYears[String(year)])
          : stored?.monthlyVolumeGoalsByYear[year] || emptyMonthlyRevenueGoals(),
      ])
    ),
    growthPctByYear: volumeGrowthPctByYear,
    sgpBaseline: sgpVolumeBaseline(params.sgpBaseline),
  });
  await Promise.all(
    yearNumbers.map((year) =>
      saveProductMonthlyRevenueGoals({
        companyId: params.companyId,
        year,
        months: derived[year],
        growthPct: growthPctByYear[year],
        volumeMonths: derivedVolume[year],
        volumeGrowthPct: volumeGrowthPctByYear[year],
      })
    )
  );
  return {
    monthlyGoalsByYear: derived,
    goalGrowthPctByYear: growthPctByYear,
    monthlyVolumeGoalsByYear: derivedVolume,
    volumeGoalGrowthPctByYear: volumeGrowthPctByYear,
  };
}

/**
 * Re-applies SGP Baseline and growth percentages to the stored dollar and
 * volume goals, e.g. after the SGP budget for the Baseline year is signed off.
 */
export async function refreshDerivedProductMonthlyGoals(params: {
  companyId: string;
  sgpBaseline: SgpBaselineGoals | null;
}): Promise<void> {
  const years = [...MONTHLY_GOAL_YEARS];
  const stored = await loadProductMonthlyGoalsByYear({ companyId: params.companyId, years });
  const derived = deriveMonthlyRevenueGoalsByYear({
    monthsByYear: stored.monthlyGoalsByYear,
    growthPctByYear: stored.goalGrowthPctByYear,
    sgpBaseline: params.sgpBaseline,
  });
  const derivedVolume = deriveMonthlyRevenueGoalsByYear({
    monthsByYear: stored.monthlyVolumeGoalsByYear,
    growthPctByYear: stored.volumeGoalGrowthPctByYear,
    sgpBaseline: sgpVolumeBaseline(params.sgpBaseline),
  });
  const changedYears = years.filter(
    (year) =>
      !sameMonthlyRevenueGoals(stored.monthlyGoalsByYear[year], derived[year]) ||
      !sameMonthlyRevenueGoals(stored.monthlyVolumeGoalsByYear[year], derivedVolume[year])
  );
  await Promise.all(
    changedYears.map((year) =>
      saveProductMonthlyRevenueGoals({
        companyId: params.companyId,
        year,
        months: derived[year],
        volumeMonths: derivedVolume[year],
      })
    )
  );
}

export async function persistParsedRevenueWorkbook(params: {
  companyId: string;
  parsed: ParsedProductRevenueWorkbook;
  /** Years with a signed-off SGP budget; the import keeps their stored SGP inputs. */
  sgpLockedYears?: number[];
}) {
  const { companyId, parsed } = params;
  const sgpLockedYears = new Set(params.sgpLockedYears || []);
  const dataThru = parsed.dataThru ? new Date(`${parsed.dataThru}T00:00:00.000Z`) : null;

  if (parsed.forecast?.rows.length) {
    const forecastYear = parsed.forecast.year || parsed.year;
    const forecastLines = parsed.forecast.rows.map((row, index) =>
      normalizeForecastLineInput(row, { customerId: row.customerId, customerName: row.customerName }, index)
    );
    await upsertForecastLines({
      companyId,
      year: forecastYear,
      dataThru: parsed.forecast.dataThru ? new Date(`${parsed.forecast.dataThru}T00:00:00.000Z`) : dataThru,
      replaceCustomer: null,
      sgpLocked: sgpLockedYears.has(forecastYear),
      lines: forecastLines,
    });
  }

  const lines = parsed.rows.map((row, index) =>
    normalizeRevenueLineInput(row, { customerId: row.customerId, customerName: row.customerName }, index)
  );
  await upsertRevenueLines({
    companyId,
    year: parsed.year,
    dataThru,
    replaceCustomer: null,
    lines,
  });
  await upsertRevenuePrices({
    companyId,
    year: parsed.year,
    prices: parsed.prices,
    sgpLocked: sgpLockedYears.has(parsed.year),
  });
  await upsertRevenueSettings({
    companyId,
    year: parsed.year,
    dataThru,
  });

  const incomingGoalUpdate = normalizeGoalUpdateSnapshot(parsed.goalUpdate);
  const incomingPyramid = normalizePyramidSnapshot(parsed.pyramid);
  const existingGoals = await loadProductGoalUpdateRaw({ companyId, year: parsed.year });
  const goalUpdate = mergeGoalUpdateSnapshots(incomingGoalUpdate, existingGoals.goalUpdate);
  const pyramid = incomingPyramid || existingGoals.pyramid;
  if (goalUpdate || pyramid) {
    await upsertProductGoalUpdate({
      companyId,
      year: parsed.year,
      dataThru,
      goalUpdate,
      pyramid,
      preserveDataThru: !dataThru,
    });
  }

  return {
    year: parsed.year,
    dataThru: parsed.dataThru,
    sheetName: parsed.sheetName,
    rowCount: lines.length,
    customerCount: new Set(lines.map((line) => `${line.customerId}||${line.customerName}`)).size,
    priceCount: parsed.prices.length,
    forecastRowCount: parsed.forecast?.rows.length || 0,
    hasGoalUpdate: Boolean(goalUpdate),
    hasPyramid: Boolean(pyramid),
  };
}

function lookupPrice(
  prices: Map<string, { contractPrice: number | null; sgpPrice: number | null }>,
  customerGroup: string,
  itemSku: string
) {
  const exact = prices.get(priceKey(customerGroup, itemSku));
  if (exact && (exact.contractPrice != null || exact.sgpPrice != null)) return exact;

  const sku = itemSku.trim().toUpperCase().replace(/\s+/g, ' ');
  let fallback = { contractPrice: null as number | null, sgpPrice: null as number | null };
  for (const [key, value] of prices) {
    if (!key.endsWith(`||${sku}`)) continue;
    fallback = {
      contractPrice: fallback.contractPrice ?? value.contractPrice,
      sgpPrice: fallback.sgpPrice ?? value.sgpPrice,
    };
  }
  return fallback;
}

/**
 * Invoiced items with no Sales Forecast line still count in actuals. They sit
 * under the customer's existing lines, or under the Infor customer when the
 * customer has no lines yet.
 */
function inforOnlyRevenueLines(params: {
  companyId: string;
  knownLines: JoinedRevenueLine[];
  unmatched: InvoiceLineSource[];
  priceMap: Map<string, { contractPrice: number | null; sgpPrice: number | null }>;
  scopedCustomerId: string;
  scopedCustomerName: string;
}): JoinedRevenueLine[] {
  const customers = new Map<string, JoinedRevenueLine>();
  for (const line of params.knownLines) {
    const key = normalizeForecastCustomerId(line.customerId);
    if (!customers.has(key)) customers.set(key, line);
  }
  const scoped = Boolean(params.scopedCustomerId || params.scopedCustomerName);
  const lines: JoinedRevenueLine[] = [];
  for (const source of params.unmatched) {
    if (isNonProductItem(params.companyId, source.itemSku)) continue;
    if (isExcludedProductCustomer(params.companyId, source.customerId)) continue;
    const known = customers.get(normalizeForecastCustomerId(source.customerId));
    if (scoped && !known) {
      const sameId =
        params.scopedCustomerId &&
        normalizeForecastCustomerId(params.scopedCustomerId) === normalizeForecastCustomerId(source.customerId);
      const sameName =
        params.scopedCustomerName && params.scopedCustomerName.toUpperCase() === source.customerName.toUpperCase();
      if (!sameId && !sameName) continue;
    }
    const customer = known || {
      customerId: source.customerId,
      customerName: source.customerName || source.customerId,
      customerGroup: '',
      team: '',
      csr: '',
    };
    const matched = lookupPrice(params.priceMap, customer.customerGroup, source.itemSku);
    lines.push({
      id: `tmp-infor-${customer.customerId}-${source.itemSku}-${source.customerPartNumber}`,
      customerId: customer.customerId,
      customerName: customer.customerName,
      customerGroup: customer.customerGroup,
      customerPartNumber: source.customerPartNumber,
      itemSku: source.itemSku,
      team: customer.team,
      csr: customer.csr,
      productionType: '',
      statusFlag: '',
      actualRevenue: source.revenue,
      sortOrder: Number.MAX_SAFE_INTEGER,
      annualBaseQty: null,
      forecastQty: emptyMonthQtyMap(),
      sgpForecastQty: emptyMonthQtyMap(),
      actualQty: source.qty,
      adjustedQty: emptyMonthQtyMap(),
      contractPrice: matched.contractPrice,
      sgpPrice: matched.sgpPrice,
    });
  }
  return lines;
}

export function serializeJoinedRevenueLine(
  line: JoinedRevenueLine,
  dataThru?: string | Date | null
) {
  const estimated = estimatedMonths(line.forecastQty, line.contractPrice);
  const sgpForecastEstimated = estimatedMonths(line.sgpForecastQty, line.sgpPrice);
  const estimatedAdjusted = adjustedEstimatedMonths(
    line.forecastQty,
    line.actualQty,
    dataThru,
    line.contractPrice,
    line.adjustedQty,
    line.actualRevenue
  );
  return {
    ...line,
    estimated,
    sgpForecastEstimated,
    estimatedAdjusted,
    sgpEstimated: sgpEstimatedDollars(line.annualBaseQty, line.sgpPrice),
    annualEstimated: annualEstimatedDollars(line.forecastQty, line.contractPrice),
    annualSgpForecastEstimated: annualEstimatedDollars(line.sgpForecastQty, line.sgpPrice),
    annualAdjusted: annualAdjustedEstimatedDollars(
      line.forecastQty,
      line.actualQty,
      dataThru,
      line.contractPrice,
      line.adjustedQty,
      line.actualRevenue
    ),
    annualYtd: annualActualRevenue(line.actualRevenue),
  };
}

export async function loadRevenueDataset(params: {
  companyId: string;
  year: number;
  customerId?: string;
  customerName?: string;
  includeAllLines?: boolean;
}) {
  const { companyId, year, customerId, customerName } = params;
  const scopedCustomerId = String(customerId || '').trim();
  const scopedCustomerName = String(customerName || '').trim();
  const revenueLineSql = scopedCustomerId
    ? `SELECT "id", "customerId", "customerName", "customerGroup", "customerPartNumber", "itemSku",
              "team", "csr", "productionType", "statusFlag", "actualRevenue", "sortOrder"
       FROM "ProductRevenueLine"
       WHERE "companyId" = $1 AND "year" = $2 AND "customerId" = $3
       ORDER BY "sortOrder" ASC, "itemSku" ASC`
    : scopedCustomerName
      ? `SELECT "id", "customerId", "customerName", "customerGroup", "customerPartNumber", "itemSku",
                "team", "csr", "productionType", "statusFlag", "actualRevenue", "sortOrder"
         FROM "ProductRevenueLine"
         WHERE "companyId" = $1 AND "year" = $2 AND "customerName" = $3
         ORDER BY "sortOrder" ASC, "itemSku" ASC`
      : `SELECT "id", "customerId", "customerName", "customerGroup", "customerPartNumber", "itemSku",
                "team", "csr", "productionType", "statusFlag", "actualRevenue", "sortOrder"
         FROM "ProductRevenueLine"
         WHERE "companyId" = $1 AND "year" = $2
         ORDER BY "sortOrder" ASC, "itemSku" ASC`;
  const revenueLineParams = scopedCustomerId
    ? [companyId, year, scopedCustomerId]
    : scopedCustomerName
      ? [companyId, year, scopedCustomerName]
      : [companyId, year];
  const catalogSourceYear = await latestProductCatalogSourceYear(companyId, year);
  // Do not launch all of these queries together. This loader also runs alongside
  // duty/freight lookups for product reports, and production has a seven-slot
  // Prisma pool. Two bounded batches keep the report responsive under cache
  // misses instead of timing out while waiting for a pooled connection.
  const [forecastRaw, revenueRowsRaw] = await Promise.all([
    loadProductForecastLinesWithCatalog({
      companyId,
      year,
      customerId: scopedCustomerId || undefined,
      customerName: scopedCustomerName || undefined,
    }),
    prisma.$queryRawUnsafe<RevenueLineRow[]>(revenueLineSql, ...revenueLineParams),
  ]);
  const [priceRows, sourcePriceRows, shipped, catalogCustomers] = await Promise.all([
    prisma.$queryRawUnsafe<RevenuePriceRow[]>(
      `SELECT "customerGroup", "itemSku", "contractPrice", "sgpPrice"
       FROM "ProductRevenuePrice"
       WHERE "companyId" = $1 AND "year" = $2`,
      companyId,
      year
    ),
    catalogSourceYear
      ? prisma.$queryRawUnsafe<RevenuePriceRow[]>(
          `SELECT "customerGroup", "itemSku", "contractPrice", "sgpPrice"
           FROM "ProductRevenuePrice"
           WHERE "companyId" = $1 AND "year" = $2`,
          companyId,
          catalogSourceYear
        )
      : Promise.resolve([] as RevenuePriceRow[]),
    loadProductActualQty({
      companyId,
      year,
      customerId: scopedCustomerId || undefined,
      customerName: scopedCustomerName || undefined,
    }),
    listProductForecastCustomersWithCatalog(companyId, year),
  ]);
  const forecastRows = withProductActualQty(forecastRaw.map(serializeForecastLine), shipped);
  const revenueRows = revenueRowsRaw.filter(
    (row) => !isNonProductItem(companyId, row.itemSku) && !isExcludedProductCustomer(companyId, row.customerId)
  );

  const priceMap = new Map<string, { contractPrice: number | null; sgpPrice: number | null }>();
  for (const row of [...sourcePriceRows, ...priceRows]) {
    const key = priceKey(row.customerGroup, row.itemSku);
    const next = {
      contractPrice: row.contractPrice == null ? null : Number(row.contractPrice),
      sgpPrice: row.sgpPrice == null ? null : Number(row.sgpPrice),
    };
    const prior = priceMap.get(key);
    if (!prior) {
      priceMap.set(key, next);
      continue;
    }
    priceMap.set(key, {
      contractPrice: next.contractPrice ?? prior.contractPrice,
      sgpPrice: next.sgpPrice ?? prior.sgpPrice,
    });
  }

  const revenueByKey = new Map(revenueRows.map((row) => [revenueLineKey(row), row]));
  const joinedByKey = new Map<string, JoinedRevenueLine>();

  for (const forecast of forecastRows) {
    const key = revenueLineKey(forecast);
    const revenue = revenueByKey.get(key);
    const group = revenue?.customerGroup || forecast.customerGroup || '';
    const matched = lookupPrice(priceMap, group, forecast.itemSku);
    joinedByKey.set(key, {
      id: revenue?.id || forecast.id,
      customerId: forecast.customerId,
      customerName: forecast.customerName,
      customerGroup: group,
      customerPartNumber: revenue?.customerPartNumber || forecast.customerPartNumber || '',
      itemSku: forecast.itemSku,
      team: revenue?.team || forecast.team || '',
      csr: revenue?.csr || forecast.csr || '',
      productionType: revenue?.productionType || forecast.productionType || '',
      statusFlag: revenue?.statusFlag || forecast.statusFlag || '',
      actualRevenue: normalizeMonthQtyMap(revenue?.actualRevenue),
      sortOrder: revenue?.sortOrder ?? forecast.sortOrder,
      annualBaseQty: forecast.annualBaseQty,
      forecastQty: forecast.forecastQty,
      sgpForecastQty: forecast.sgpForecastQty,
      actualQty: forecast.actualQty,
      adjustedQty: forecast.adjustedQty,
      contractPrice: matched.contractPrice,
      sgpPrice: matched.sgpPrice,
    });
  }

  for (const revenue of revenueRows) {
    const key = revenueLineKey(revenue);
    if (joinedByKey.has(key)) continue;
    const matched = lookupPrice(priceMap, revenue.customerGroup || '', revenue.itemSku);
    joinedByKey.set(key, {
      id: revenue.id,
      customerId: revenue.customerId,
      customerName: revenue.customerName,
      customerGroup: revenue.customerGroup || '',
      customerPartNumber: revenue.customerPartNumber || '',
      itemSku: revenue.itemSku,
      team: revenue.team || '',
      csr: revenue.csr || '',
      productionType: revenue.productionType || '',
      statusFlag: revenue.statusFlag || '',
      actualRevenue: normalizeMonthQtyMap(revenue.actualRevenue),
      sortOrder: revenue.sortOrder,
      annualBaseQty: null,
      forecastQty: emptyMonthQtyMap(),
      sgpForecastQty: emptyMonthQtyMap(),
      actualQty: emptyMonthQtyMap(),
      adjustedQty: emptyMonthQtyMap(),
      contractPrice: matched.contractPrice,
      sgpPrice: matched.sgpPrice,
    });
  }

  const forecastKeys = new Set(forecastRows.map((row) => revenueLineKey(row)));
  const joinedLines = Array.from(joinedByKey.values());
  const revenueOnlyWithQty = withProductActualQty(
    joinedLines.filter((line) => !forecastKeys.has(revenueLineKey(line))),
    shipped
  );
  const inforOnlyLines = inforOnlyRevenueLines({
    companyId,
    knownLines: joinedLines,
    unmatched: unmatchedInvoiceSources([forecastRows, revenueOnlyWithQty], shipped.actuals),
    priceMap,
    scopedCustomerId,
    scopedCustomerName,
  });
  // Actual dollars are Infor invoiced dollars, matched to lines like the actual
  // units. Companies without invoice lines price shipped units at contract
  // price. The workbook's actual revenue is never used.
  const { revenueByExact, revenueByItem } = shipped.actuals;
  const invoicedDollars: CsiShippedActuals | null =
    revenueByExact && revenueByItem
      ? { ok: true, asOf: shipped.actuals.asOf, byExact: revenueByExact, byItem: revenueByItem }
      : null;
  const withActualDollars = (lines: JoinedRevenueLine[]) =>
    invoicedDollars
      ? overlayInvoicedRevenueActuals(lines, invoicedDollars)
      : lines.map((line) => ({ ...line, actualRevenue: estimatedMonths(line.actualQty, line.contractPrice) }));
  const allLines = [
    ...withActualDollars(joinedLines.filter((line) => forecastKeys.has(revenueLineKey(line)))),
    ...withActualDollars(revenueOnlyWithQty),
    ...inforOnlyLines,
  ].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.itemSku.localeCompare(b.itemSku);
  });

  const scoped = customerId
    ? allLines.filter((line) => line.customerId === customerId)
    : customerName
      ? allLines.filter((line) => line.customerName === customerName)
      : allLines;

  const customersMap = new Map<string, { customerId: string; customerName: string; key: string; label: string; lineCount: number }>();
  for (const row of catalogCustomers.customers) {
    customersMap.set(row.key, row);
  }
  for (const line of allLines) {
    const key = `${line.customerId}||${line.customerName}`;
    if (customersMap.has(key)) continue;
    customersMap.set(key, {
      customerId: line.customerId,
      customerName: line.customerName,
      key,
      label: line.customerName || line.customerId || 'Unknown customer',
      lineCount: 1,
    });
  }
  const customers = Array.from(customersMap.values()).sort((a, b) => a.label.localeCompare(b.label));

  const includeLines = Boolean(customerId || customerName || params.includeAllLines);
  const dataThru = shipped.actuals.ok ? actualsClosedThrough(year, shipped.actuals.asOf) : null;
  // Prices match on each row's stored group; the displayed group is the customer's one group.
  const customerGroups = includeLines ? await loadCustomerGroups(companyId) : new Map<string, string>();
  return {
    year,
    catalogSourceYear,
    dataThru,
    shippingDays: buildShippingCalendar(year),
    priceCount: priceMap.size,
    customers,
    companyLineCount: includeLines
      ? catalogCustomers.customers.reduce((sum, row) => sum + Number(row.lineCount || 0), 0)
      : allLines.length,
    totals: summarizeRevenueLines(includeLines ? scoped : allLines, dataThru),
    lines: includeLines
      ? withCustomerGroups(scoped, customerGroups).map((line) => serializeJoinedRevenueLine(line, dataThru))
      : [],
  };
}
