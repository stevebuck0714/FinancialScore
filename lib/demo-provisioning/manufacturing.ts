import prisma from '@/lib/prisma';
import { publishMonthFromDailySnapshots } from '@/lib/financial/publish-month-service';
import { ensureProductRevenueTables, normalizeRevenueLineInput, upsertRevenueLines, upsertRevenuePrices } from '@/lib/operations/product-revenue-actual-db';
import { ensureProductRevenueForecastTables, normalizeForecastLineInput, upsertForecastLines } from '@/lib/operations/product-revenue-forecast-db';
import {
  ensureVendorMonthlyForecastTables,
  normalizeVendorForecastLineInput,
  upsertVendorForecastLines,
} from '@/lib/operations/vendor-monthly-forecast-db';

export type DemoProduct = {
  sku: string;
  name: string;
  category: string;
  site: string;
  price: number;
  mix: number;
  cogsPct: number;
  vendor: readonly [string, string];
  productionType: string;
};

export type DemoCustomer = readonly [id: string, name: string, group: string];

/**
 * A manufacturing demo company. Balance sheet amounts scale with
 * `trailingAnnualRevenue` against the Filtech baseline, so Filtech's own
 * figures stay exactly as originally provisioned.
 */
export type ManufacturingDemoProfile = {
  /** Tags every row this profile writes; re-provisioning replaces rows with the same tag. */
  source: string;
  partNumberPrefix: string;
  trailingAnnualRevenue: number;
  products: readonly DemoProduct[];
  customers: readonly DemoCustomer[];
  teams: readonly [string, string];
  csrs: readonly [string, string];
  /** Without it every month has the same margins, so Pulse alerts and goal checks never trip. */
  variation?: DemoVariation;
};

const EXPENSE_LINES = ['payroll', 'rent', 'marketing', 'professionalFees', 'insurance', 'infrastructure', 'otherExpense'] as const;
type ExpenseLine = (typeof EXPENSE_LINES)[number];
const EXPENSE_SHARES: Record<ExpenseLine, number> = {
  payroll: 0.34,
  rent: 0.14,
  marketing: 0.12,
  professionalFees: 0.08,
  insurance: 0.05,
  infrastructure: 0.09,
  otherExpense: 0.18,
};

export type DemoVariationEvent = {
  /** 1 is the last completed month before the as-of date. */
  monthsAgo: number;
  /** Replaces the random monthly revenue factor. */
  revenue?: number;
  /** Added to the COGS share of revenue, e.g. 0.05 is five points. */
  cogsPctDelta?: number;
  /** Multiplies individual expense lines for the month. */
  expense?: Partial<Record<ExpenseLine, number>>;
};

export type DemoVariation = {
  /** Random monthly revenue factor range, e.g. 0.08 is ±8%. */
  revenueSwing: number;
  /** Random monthly COGS share range, e.g. 0.025 is ±2.5 points. */
  cogsPctSwing: number;
  /** Random monthly range for each expense line, e.g. 0.18 is ±18%. */
  expenseSwing: number;
  /** Random daily revenue range, e.g. 0.06 is ±6%. */
  dailySwing: number;
  events: readonly DemoVariationEvent[];
};

const BASELINE_ANNUAL_REVENUE = 20_400_000;
export const DEMO_CUSTOMER_MIX = [0.34, 0.27, 0.22, 0.17];

type Day = {
  date: Date;
  revenue: number;
  cogsTotal: number;
  expense: number;
  expenseLines: Record<ExpenseLine, number>;
  cash: number;
  ar: number;
  inventory: number;
  ap: number;
};

/** Deterministic 0..1 value per key, so re-provisioning produces the same demo numbers. */
function seededUnit(key: string) {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function seededSwing(key: string, swing: number) {
  return (seededUnit(key) * 2 - 1) * swing;
}

type MonthFactors = { revenue: number; cogsPctDelta: number; expense: Record<ExpenseLine, number> };

function monthFactors(profile: ManufacturingDemoProfile, date: Date, asOf: Date): MonthFactors {
  const variation = profile.variation;
  const expense = Object.fromEntries(EXPENSE_LINES.map((line) => [line, 1])) as Record<ExpenseLine, number>;
  if (!variation) return { revenue: 1, cogsPctDelta: 0, expense };

  const key = `${profile.source}:${monthKey(date)}`;
  const monthsAgo = (asOf.getUTCFullYear() - date.getUTCFullYear()) * 12 + asOf.getUTCMonth() - date.getUTCMonth();
  const event = variation.events.find((candidate) => candidate.monthsAgo === monthsAgo);
  for (const line of EXPENSE_LINES) {
    expense[line] = (1 + seededSwing(`${key}:${line}`, variation.expenseSwing)) * (event?.expense?.[line] ?? 1);
  }
  return {
    revenue: event?.revenue ?? 1 + seededSwing(`${key}:revenue`, variation.revenueSwing),
    cogsPctDelta: seededSwing(`${key}:cogs`, variation.cogsPctSwing) + (event?.cogsPctDelta ?? 0),
    expense,
  };
}

export function utcDate(year: number, month: number, day = 1) {
  return new Date(Date.UTC(year, month, day));
}

export function isBusinessDay(date: Date) {
  const weekday = date.getUTCDay();
  return weekday > 0 && weekday < 6;
}

export function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function monthKey(date: Date) {
  return dateKey(date).slice(0, 7);
}

/** Product and vendor report lines hold one year each, keyed by month number ("1"–"12"). */
function reportMonthKey(date: Date) {
  return String(date.getUTCMonth() + 1);
}

function monthsInRange(start: Date, end: Date) {
  const months: Date[] = [];
  for (let date = utcDate(start.getUTCFullYear(), start.getUTCMonth()); date <= end; date = utcDate(date.getUTCFullYear(), date.getUTCMonth() + 1)) {
    months.push(date);
  }
  return months;
}

function previousMonths(end: Date, count: number) {
  return utcDate(end.getUTCFullYear(), end.getUTCMonth() - count + 1);
}

export function numeric(value: number) {
  return Math.round(value * 100) / 100;
}

function buildDays(profile: ManufacturingDemoProfile, asOf: Date, months: number): Day[] {
  const scale = profile.trailingAnnualRevenue / BASELINE_ANNUAL_REVENUE;
  const start = previousMonths(asOf, months);
  const days: Day[] = [];
  const workdays: Date[] = [];
  for (let date = start; date <= asOf; date = new Date(date.getTime() + 86_400_000)) {
    if (isBusinessDay(date)) workdays.push(new Date(date));
  }

  const baseRevenue = profile.trailingAnnualRevenue / 260;
  workdays.forEach((date, index) => {
    const seasonality = 1 + Math.sin((date.getUTCMonth() / 12) * Math.PI * 2) * 0.09;
    const trend = 0.93 + (index / Math.max(1, workdays.length - 1)) * 0.14;
    const weekday = [0, 0.94, 1.01, 1.04, 1.02, 0.99, 0][date.getUTCDay()];
    const plannedRevenue = numeric(baseRevenue * seasonality * trend * weekday);
    const factors = monthFactors(profile, date, asOf);
    const dayFactor = profile.variation ? 1 + seededSwing(`${profile.source}:${dateKey(date)}`, profile.variation.dailySwing) : 1;
    const revenue = profile.variation ? numeric(plannedRevenue * factors.revenue * dayFactor) : plannedRevenue;
    const cogsTotal = numeric(revenue * (0.455 + factors.cogsPctDelta));
    // Operating costs follow the plan, not the month's actual sales, so a weak month squeezes margin.
    const plannedExpense = numeric(plannedRevenue * 0.295);
    const expenseLines = {} as Record<ExpenseLine, number>;
    for (const line of EXPENSE_LINES) {
      expenseLines[line] = numeric(plannedExpense * EXPENSE_SHARES[line] * factors.expense[line]);
    }
    if (!profile.variation) {
      expenseLines.otherExpense = numeric(
        plannedExpense - EXPENSE_LINES.filter((line) => line !== 'otherExpense').reduce((sum, line) => sum + expenseLines[line], 0),
      );
    }
    const expense = profile.variation
      ? numeric(EXPENSE_LINES.reduce((sum, line) => sum + expenseLines[line], 0))
      : plannedExpense;
    const cash = numeric((1_450_000 + index * 1_250 + Math.sin(index / 13) * 95_000) * scale);
    const ar = numeric(revenue * (0.92 + (index % 5) * 0.03));
    const inventory = numeric(revenue * 1.62);
    const ap = numeric(cogsTotal * 0.84);
    days.push({ date, revenue, cogsTotal, expense, expenseLines, cash, ar, inventory, ap });
  });
  return days;
}

function daySnapshot(profile: ManufacturingDemoProfile, day: Day) {
  const scale = profile.trailingAnnualRevenue / BASELINE_ANNUAL_REVENUE;
  const cogsPayroll = numeric(day.cogsTotal * 0.23);
  const cogsMaterials = numeric(day.cogsTotal * 0.53);
  const cogsContractors = numeric(day.cogsTotal * 0.12);
  const cogsOther = numeric(day.cogsTotal - cogsPayroll - cogsMaterials - cogsContractors);
  const { payroll, rent, marketing, professionalFees, insurance, infrastructure, otherExpense } = day.expenseLines;
  const otherCA = numeric(280_000 * scale);
  const fixedAssets = numeric(4_850_000 * scale);
  const totalAssets = numeric(day.cash + day.ar + day.inventory + otherCA + fixedAssets);
  const otherCL = numeric(410_000 * scale);
  const ltd = numeric(2_100_000 * scale);
  const ownersCapital = numeric(2_400_000 * scale);
  const totalLiab = numeric(day.ap + otherCL + ltd);
  const retainedEarnings = numeric(totalAssets - totalLiab - ownersCapital);
  return {
    snapshotDate: day.date,
    frequency: 'daily',
    sourcePlatform: profile.source,
    sourceRunId: `${profile.source}:${dateKey(day.date)}`,
    revenue: day.revenue,
    expense: day.expense,
    cogsPayroll,
    cogsContractors,
    cogsMaterials,
    cogsOther,
    cogsTotal: day.cogsTotal,
    payroll,
    rent,
    marketing,
    professionalFees,
    insurance,
    infrastructure,
    otherExpense,
    cash: day.cash,
    ar: day.ar,
    inventory: day.inventory,
    otherCA,
    tca: numeric(day.cash + day.ar + day.inventory + otherCA),
    fixedAssets,
    totalAssets,
    ap: day.ap,
    otherCL,
    tcl: numeric(day.ap + otherCL),
    ltd,
    totalLiab,
    ownersCapital,
    retainedEarnings,
    totalEquity: numeric(ownersCapital + retainedEarnings),
    totalLAndE: totalAssets,
  };
}

function monthlyRevenueMap(days: Day[]) {
  const revenue = new Map<string, number>();
  for (const day of days) {
    const key = monthKey(day.date);
    revenue.set(key, (revenue.get(key) || 0) + day.revenue);
  }
  return revenue;
}

async function seedProductAndVendorReports(profile: ManufacturingDemoProfile, companyId: string, days: Day[], asOf: Date) {
  await Promise.all([ensureProductRevenueTables(), ensureVendorMonthlyForecastTables(), ensureProductRevenueForecastTables()]);
  const monthlyRevenue = monthlyRevenueMap(days);
  const years = [...new Set(days.map((day) => day.date.getUTCFullYear()))];

  for (const year of years) {
    const yearlyDays = days.filter((day) => day.date.getUTCFullYear() === year);
    const dataThru = year === asOf.getUTCFullYear() ? asOf : utcDate(year, 11, 31);
    const revenueLines = [];
    const forecastLines = [];
    const vendorLines = [];
    const prices = [];

    for (const [customerIndex, [customerId, customerName, customerGroup]] of profile.customers.entries()) {
      for (const [productIndex, product] of profile.products.entries()) {
        const mix = product.mix * (DEMO_CUSTOMER_MIX[customerIndex] || 0.2);
        const actualRevenue: Record<string, number> = {};
        const actualQty: Record<string, number> = {};
        const forecastQty: Record<string, number> = {};
        for (const day of yearlyDays) {
          const key = reportMonthKey(day.date);
          actualRevenue[key] = numeric((actualRevenue[key] || 0) + day.revenue * mix);
        }
        for (const month of monthsInRange(utcDate(year, 0), utcDate(year, 11, 31))) {
          const key = reportMonthKey(month);
          const revenue = actualRevenue[key] || (monthlyRevenue.get(monthKey(month)) || 0) * mix;
          actualQty[key] = Math.round(revenue / product.price);
          forecastQty[key] = Math.round(actualQty[key] * (1.04 + productIndex * 0.01));
        }

        const common = {
          customerId,
          customerName,
          customerGroup,
          customerPartNumber: `${profile.partNumberPrefix}-${customerIndex + 1}${productIndex + 1}`,
          itemSku: product.sku,
          team: customerIndex < 2 ? profile.teams[0] : profile.teams[1],
          csr: customerIndex < 2 ? profile.csrs[0] : profile.csrs[1],
          productionType: product.productionType,
          statusFlag: 'ACTIVE',
        };
        revenueLines.push(normalizeRevenueLineInput({ ...common, actualRevenue }, { customerId, customerName }, revenueLines.length));
        forecastLines.push(normalizeForecastLineInput({
          ...common,
          annualBaseQty: Object.values(actualQty).reduce((sum, value) => sum + value, 0),
          forecastQty,
          actualQty,
        }, { customerId, customerName }, forecastLines.length));
        vendorLines.push(normalizeVendorForecastLineInput({
          ...common,
          vendorId: product.vendor[0],
          vendorName: product.vendor[1],
          annualBaseQty: Object.values(actualQty).reduce((sum, value) => sum + value, 0),
          forecastQty,
          actualQty,
        }, { vendorId: product.vendor[0], vendorName: product.vendor[1] }, vendorLines.length));
        prices.push({ customerGroup, itemSku: product.sku, contractPrice: product.price, sgpPrice: numeric(product.price * 1.04) });
      }
    }

    await upsertRevenueLines({ companyId, year, dataThru, lines: revenueLines });
    await upsertRevenuePrices({ companyId, year, prices });
    await upsertForecastLines({ companyId, year, dataThru, lines: forecastLines });
    await upsertVendorForecastLines({ companyId, year, dataThru, lines: vendorLines });
  }
}

export async function provisionManufacturingDemoData(
  profile: ManufacturingDemoProfile,
  params: { companyId: string; asOf?: Date; months?: number },
) {
  const { companyId } = params;
  const asOf = params.asOf ? new Date(params.asOf) : new Date();
  const end = utcDate(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
  const months = Math.max(24, params.months || 24);
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { id: true, name: true, addressCountry: true },
  });
  if (!company) throw new Error(`Company ${companyId} does not exist.`);
  const owner =
    await prisma.user.findFirst({ where: { companyId }, select: { id: true } }) ??
    await prisma.user.findFirst({ where: { role: 'SITEADMIN' }, select: { id: true }, orderBy: { createdAt: 'asc' } });
  if (!owner) throw new Error(`Company ${companyId} needs a company user or site admin before financial history can be provisioned.`);

  const days = buildDays(profile, end, months);
  const snapshots = days.map((day) => daySnapshot(profile, day));
  await prisma.$transaction(async (tx) => {
    await tx.company.update({
      where: { id: companyId },
      data: { baseCurrency: 'USD', reportingCurrency: null, locale: 'en-US' },
    });
    await tx.dailyFinancialMappedLine.deleteMany({ where: { companyId, sourcePlatform: profile.source } });
    await tx.dailyFinancialSnapshot.deleteMany({ where: { companyId, sourcePlatform: profile.source } });
    await tx.dailyFinancialSnapshot.createMany({ data: snapshots.map((row) => ({ companyId, ...row })) });

    const sourceRecords = await tx.financialRecord.findMany({
      where: { companyId, fileName: { startsWith: `${profile.source}-` } },
      select: { id: true },
    });
    await tx.monthlyFinancial.deleteMany({ where: { financialRecordId: { in: sourceRecords.map((record) => record.id) } } });
    await tx.financialRecord.deleteMany({ where: { id: { in: sourceRecords.map((record) => record.id) } } });
    const financialRecord = await tx.financialRecord.create({
      data: {
        companyId,
        uploadedByUserId: owner.id,
        fileName: `${profile.source}-${dateKey(end)}`,
        rawData: { source: profile.source, months, trailingAnnualRevenueTarget: profile.trailingAnnualRevenue },
        columnMapping: { source: profile.source, currency: 'USD' },
      },
    });
    const grouped = new Map<string, typeof snapshots>();
    for (const snapshot of snapshots) {
      const key = monthKey(snapshot.snapshotDate);
      grouped.set(key, [...(grouped.get(key) || []), snapshot]);
    }
    await tx.monthlyFinancial.createMany({
      data: [...grouped.entries()].map(([key, rows]) => {
        const latest = rows.at(-1)!;
        const sum = (field: 'revenue' | 'expense' | 'cogsTotal') => numeric(rows.reduce((total, row) => total + Number(row[field]), 0));
        return {
          companyId,
          financialRecordId: financialRecord.id,
          monthDate: new Date(`${key}-01T00:00:00.000Z`),
          revenue: sum('revenue'),
          expense: sum('expense'),
          cogsTotal: sum('cogsTotal'),
          cash: latest.cash,
          ar: latest.ar,
          inventory: latest.inventory,
          ap: latest.ap,
          totalAssets: latest.totalAssets,
          totalLiab: latest.totalLiab,
          totalEquity: latest.totalEquity,
          totalLAndE: latest.totalLAndE,
        };
      }),
    });
  }, { timeout: 120_000 });

  // Financial Reporting only shows published months; the current month stays open.
  const closedMonths = [...new Set(snapshots.map((row) => monthKey(row.snapshotDate)))].filter((key) => key < monthKey(new Date()));
  const publishedMonths = new Set<string>();
  for (const month of closedMonths) {
    if (publishedMonths.has(month)) continue;
    const result = await publishMonthFromDailySnapshots({ companyId, month, force: true, actingUserId: owner.id });
    if (!result.success) throw new Error(`Publishing ${month} failed: ${result.error || 'unknown error'}`);
    for (const published of result.publishedMonths) publishedMonths.add(published);
  }

  await seedProductAndVendorReports(profile, companyId, days, end);
  await prisma.derivedApiCache.deleteMany({ where: { namespace: 'product-revenue-report', cacheKey: { contains: companyId } } });

  const trailingStart = new Date(end);
  trailingStart.setUTCFullYear(trailingStart.getUTCFullYear() - 1);
  const trailingRevenue = numeric(days.filter((day) => day.date > trailingStart).reduce((total, day) => total + day.revenue, 0));
  return {
    companyId,
    companyName: company.name,
    currency: 'USD',
    country: company.addressCountry,
    months,
    dailyFinancialSnapshots: snapshots.length,
    monthlyFinancials: new Set(snapshots.map((row) => monthKey(row.snapshotDate))).size,
    publishedMonths: publishedMonths.size,
    trailingAnnualRevenue: trailingRevenue,
    productYears: [...new Set(days.map((day) => day.date.getUTCFullYear()))],
  };
}
