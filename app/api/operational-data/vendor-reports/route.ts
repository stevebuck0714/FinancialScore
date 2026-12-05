import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { formatEstDate } from '@/lib/time/eastern';
import { ensureProductRevenueTables } from '@/lib/operations/product-revenue-actual-db';
import { ensureVendorMonthlyForecastTables, assertVendorsForecastAccess } from '@/lib/operations/vendor-monthly-forecast-db';
import { ensureVendorForecastFromInfor } from '@/lib/operations/vendor-forecast-infor';
import { buildMockVendorReportsPayload } from '@/lib/operations/sector-mock-data';

export const dynamic = 'force-dynamic';

type ForecastRow = {
  vendorId: string;
  vendorName: string;
  itemSku: string;
  productionType: string | null;
  forecastQty: unknown;
  actualQty: unknown;
};

type PriceRow = {
  itemSku: string;
  contractPrice: number | null;
  sgpPrice: number | null;
};

function asYear(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100
    ? parsed
    : Number(formatEstDate(new Date()).slice(0, 4));
}

function qtyForMonth(value: unknown, month: number): number {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
  const candidate = Number((value as Record<string, unknown>)[String(month)]);
  return Number.isFinite(candidate) ? candidate : 0;
}

function recentMonthNumbers(): number[] {
  const month = Number(formatEstDate(new Date()).slice(5, 7));
  return Array.from({ length: 6 }, (_, index) => ((month - 6 + index + 12) % 12) + 1);
}

function monthLabel(month: number): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2024, month - 1, 1)));
}

export async function GET(request: NextRequest) {
  try {
    const companyId = String(request.nextUrl.searchParams.get('companyId') || '').trim();
    if (!companyId) return NextResponse.json({ error: 'Company ID is required' }, { status: 400 });

    const denied = await assertVendorsForecastAccess(companyId);
    if (denied) return denied;

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { forceOperationalMockData: true, industrySectorCategory: true },
    });
    if (company?.forceOperationalMockData) {
      return NextResponse.json(buildMockVendorReportsPayload(companyId, company.industrySectorCategory));
    }

    // QBO purchase-document lines are the source of truth for vendor spend.
    // They intentionally do not use payment facts, which describe cash timing
    // and would double-count posted purchase activity.
    const qboLineCount = await prisma.qboVendorPurchaseLine.count({ where: { companyId } });
    if (qboLineCount > 0) {
      const today = formatEstDate(new Date());
      const currentYear = Number(today.slice(0, 4));
      const month = Number(today.slice(5, 7));
      const yearStart = new Date(Date.UTC(currentYear, 0, 1));
      const priorYearStart = new Date(Date.UTC(currentYear - 1, 0, 1));
      const sixMonthsAgo = new Date(Date.UTC(currentYear, month - 6, 1));
      const historyMonths = Array.from({ length: 6 }, (_, index) => {
        const start = new Date(Date.UTC(currentYear, month - 7 + index, 1));
        return { key: start.toISOString().slice(0, 7), label: monthLabel(start.getUTCMonth() + 1) };
      });
      const historyStart = new Date(`${historyMonths[0].key}-01T00:00:00.000Z`);
      const historyEnd = new Date(Date.UTC(currentYear, month - 1, 1));
      const [vendors, items, lines, payments, recentPayments] = await Promise.all([
        prisma.qboVendorMaster.findMany({ where: { companyId }, orderBy: { vendorName: 'asc' } }),
        prisma.qboItemMaster.findMany({ where: { companyId } }),
        prisma.qboVendorPurchaseLine.findMany({
          where: { companyId },
          select: {
            transactionType: true, transactionDate: true, vendorId: true, vendorName: true, itemId: true,
            amount: true, expenseAccountName: true, className: true, departmentName: true,
          },
        }),
        prisma.aPPaymentFact.findMany({
          where: { companyId, paymentDate: { gte: yearStart } },
          select: { vendorId: true, vendorName: true, paidAmountHome: true },
        }),
        prisma.aPPaymentFact.findMany({
          where: { companyId, paymentDate: { gte: historyStart, lt: historyEnd } },
          select: { vendorId: true, vendorName: true, paymentDate: true, paidAmountHome: true },
        }),
      ]);
      const itemById = new Map(items.map((item) => [item.itemId, item]));
      const paymentYtdByVendor = new Map<string, number>();
      payments.forEach((payment) => {
        const key = payment.vendorId || payment.vendorName;
        paymentYtdByVendor.set(key, (paymentYtdByVendor.get(key) || 0) + Number(payment.paidAmountHome || 0));
      });
      const actualPurchaseTypes = new Set(['BILL', 'PURCHASE', 'VENDOR_CREDIT']);
      const catalogByVendor = new Map(vendors.map((vendor) => [vendor.vendorId, {
        vendorId: vendor.vendorId,
        vendorName: vendor.vendorName,
        termsCode: vendor.termsName || '—',
        status: vendor.active ? 'Active' : 'Inactive',
        lastPurchaseDate: null as string | null,
        purchaseYtd: 0,
        purchaseLastYear: 0,
        payYtd: paymentYtdByVendor.get(vendor.vendorId) || 0,
        payLastYear: 0,
      }]));
      lines.forEach((line) => {
        if (!actualPurchaseTypes.has(line.transactionType)) return;
        const key = line.vendorId || line.vendorName;
        const catalog = catalogByVendor.get(key) || {
          vendorId: key,
          vendorName: line.vendorName,
          termsCode: '—',
          status: 'Active',
          lastPurchaseDate: null as string | null,
          purchaseYtd: 0,
          purchaseLastYear: 0,
          payYtd: paymentYtdByVendor.get(key) || 0,
          payLastYear: 0,
        };
        const date = line.transactionDate.toISOString().slice(0, 10);
        if (line.transactionType !== 'VENDOR_CREDIT' && (!catalog.lastPurchaseDate || date > catalog.lastPurchaseDate)) {
          catalog.lastPurchaseDate = date;
        }
        if (line.transactionDate >= yearStart) catalog.purchaseYtd += Number(line.amount || 0);
        if (line.transactionDate >= priorYearStart && line.transactionDate < yearStart) {
          catalog.purchaseLastYear += Number(line.amount || 0);
        }
        catalogByVendor.set(key, catalog);
      });
      const spendCategories = new Map<string, number>();
      lines.forEach((line) => {
        if (!actualPurchaseTypes.has(line.transactionType) || line.transactionDate < sixMonthsAgo) return;
        const item = line.itemId ? itemById.get(line.itemId) : null;
        const category = line.expenseAccountName || line.className || line.departmentName || item?.itemType || 'Uncategorized';
        spendCategories.set(category, (spendCategories.get(category) || 0) + Number(line.amount || 0));
      });
      const paymentHistoryByVendor = new Map<string, { vendorName: string; totalPaid: number; byMonth: Map<string, number> }>();
      recentPayments.forEach((payment) => {
        const key = payment.vendorId || payment.vendorName;
        const amount = Number(payment.paidAmountHome || 0);
        const row = paymentHistoryByVendor.get(key) || {
          vendorName: catalogByVendor.get(key)?.vendorName || payment.vendorName || key,
          totalPaid: 0,
          byMonth: new Map<string, number>(),
        };
        const monthKey = payment.paymentDate.toISOString().slice(0, 7);
        row.totalPaid += amount;
        row.byMonth.set(monthKey, (row.byMonth.get(monthKey) || 0) + amount);
        paymentHistoryByVendor.set(key, row);
      });
      const paymentHistory = [...paymentHistoryByVendor.values()]
        .filter((row) => row.totalPaid !== 0)
        .map((row) => ({
          vendorName: row.vendorName,
          totalPaid: row.totalPaid,
          months: historyMonths.map((entry) => ({ month: entry.label, amount: row.byMonth.get(entry.key) || 0 })),
        }))
        .sort((a, b) => b.totalPaid - a.totalPaid);
      const totalPaid = paymentHistory.reduce((sum, row) => sum + row.totalPaid, 0);
      const concentration = paymentHistory.slice(0, 10).map((row) => ({
        vendorName: row.vendorName,
        spend: row.totalPaid,
        sharePct: totalPaid ? (row.totalPaid / totalPaid) * 100 : 0,
      }));
      return NextResponse.json({
        year: currentYear,
        asOf: today,
        hasData: true,
        dataSource: 'QBO_PURCHASE_LINES',
        catalog: [...catalogByVendor.values()].filter((row) =>
          row.purchaseYtd !== 0 || row.purchaseLastYear !== 0 || row.payYtd !== 0 || row.lastPurchaseDate
        ).sort((a, b) => b.purchaseYtd - a.purchaseYtd),
        itemVolumePricing: [],
        paymentHistory,
        concentration,
        priceChanges: [],
        spendByItemCategory: [...spendCategories.entries()]
          .map(([category, spend]) => ({ category, spend }))
          .sort((a, b) => b.spend - a.spend),
      });
    }

    await Promise.all([ensureVendorMonthlyForecastTables(), ensureProductRevenueTables()]);
    const year = asYear(request.nextUrl.searchParams.get('year'));
    await ensureVendorForecastFromInfor(companyId, year).catch((error) => {
      console.error('[vendor-reports] Infor forecast refresh failed', error);
    });
    const months = recentMonthNumbers();
    const latestSnapshot = await prisma.vendorSnapshot.findFirst({
      where: { companyId },
      orderBy: { snapshotDate: 'desc' },
      select: { snapshotDate: true },
    });
    const [snapshots, payments, forecastRows, prices] = await Promise.all([
      latestSnapshot
        ? prisma.vendorSnapshot.findMany({
            where: { companyId, snapshotDate: latestSnapshot.snapshotDate },
            select: {
              vendorId: true, vendorName: true, termsCode: true, status: true, lastPurchaseDate: true,
              purchaseYtd: true, purchaseLastYear: true, payYtd: true, payLastYear: true,
            },
            orderBy: { purchaseYtd: 'desc' },
          })
        : [],
      prisma.aPPaymentFact.findMany({
        where: {
          companyId,
          paymentDate: { gte: new Date(Date.UTC(year, Number(formatEstDate(new Date()).slice(5, 7)) - 6, 1)) },
        },
        select: { vendorId: true, vendorName: true, paymentDate: true, paidAmountHome: true },
        orderBy: { paymentDate: 'asc' },
      }),
      prisma.$queryRawUnsafe<ForecastRow[]>(
        `SELECT "vendorId", "vendorName", "itemSku", "productionType", "forecastQty", "actualQty"
           FROM "VendorMonthlyForecastLine"
          WHERE "companyId" = $1 AND "year" = $2`,
        companyId, year
      ),
      prisma.$queryRawUnsafe<PriceRow[]>(
        `SELECT "itemSku", "contractPrice", "sgpPrice"
           FROM "ProductRevenuePrice"
          WHERE "companyId" = $1 AND "year" = $2`,
        companyId, year
      ),
    ]);

    // Prices are per customer group, and SGP is set for only some groups. Keep
    // contract and SGP from the same group: prefer a group that has both.
    const hasBoth = (row: PriceRow) => row.contractPrice != null && row.sgpPrice != null;
    const priceBySku = new Map<string, PriceRow>();
    prices.forEach((row) => {
      const existing = priceBySku.get(row.itemSku);
      const better =
        !existing ||
        (hasBoth(row) && !hasBoth(existing)) ||
        (hasBoth(row) === hasBoth(existing) && Number(row.contractPrice || 0) > Number(existing.contractPrice || 0));
      if (better) priceBySku.set(row.itemSku, row);
    });
    const paymentByVendor = new Map<string, number>();
    const paymentsByMonth = new Map<string, Map<number, number>>();
    payments.forEach((payment) => {
      const key = payment.vendorId || payment.vendorName;
      const amount = Number(payment.paidAmountHome || 0);
      paymentByVendor.set(key, (paymentByVendor.get(key) || 0) + amount);
      const month = payment.paymentDate.getUTCMonth() + 1;
      const totals = paymentsByMonth.get(key) || new Map<number, number>();
      totals.set(month, (totals.get(month) || 0) + amount);
      paymentsByMonth.set(key, totals);
    });

    const catalog = snapshots.map((snapshot) => ({
      vendorId: snapshot.vendorId,
      vendorName: snapshot.vendorName,
      termsCode: snapshot.termsCode || '—',
      status: snapshot.status || '—',
      lastPurchaseDate: snapshot.lastPurchaseDate?.toISOString().slice(0, 10) || null,
      purchaseYtd: Number(snapshot.purchaseYtd || 0),
      purchaseLastYear: Number(snapshot.purchaseLastYear || 0),
      payYtd: Number(snapshot.payYtd || 0),
      payLastYear: Number(snapshot.payLastYear || 0),
    }));
    const itemVolumePricing = forecastRows.map((row) => {
      const price = priceBySku.get(row.itemSku);
      const actual6mo = months.reduce((sum, month) => sum + qtyForMonth(row.actualQty, month), 0);
      const forecast6mo = months.reduce((sum, month) => sum + qtyForMonth(row.forecastQty, month), 0);
      return {
        vendorName: row.vendorName,
        itemSku: row.itemSku,
        actual6mo,
        forecast6mo,
        contractPrice: Number(price?.contractPrice || 0),
        sgpPrice: Number(price?.sgpPrice || 0),
      };
    }).sort((a, b) => b.actual6mo - a.actual6mo || b.forecast6mo - a.forecast6mo);

    const paymentHistory = Array.from(
      new Set([...catalog.map((row) => row.vendorId), ...paymentByVendor.keys()])
    ).map((vendorKey) => {
      const snapshot = catalog.find((row) => row.vendorId === vendorKey);
      const paymentMonths = paymentsByMonth.get(vendorKey) || new Map<number, number>();
      return {
        vendorName: snapshot?.vendorName || payments.find((row) => (row.vendorId || row.vendorName) === vendorKey)?.vendorName || vendorKey,
        totalPaid: paymentByVendor.get(vendorKey) || 0,
        months: months.map((month) => ({ month: monthLabel(month), amount: paymentMonths.get(month) || 0 })),
      };
    }).sort((a, b) => b.totalPaid - a.totalPaid);

    const totalSpend = paymentHistory.reduce((sum, row) => sum + row.totalPaid, 0);
    const concentration = paymentHistory.slice(0, 10).map((row) => ({
      vendorName: row.vendorName,
      spend: row.totalPaid,
      sharePct: totalSpend ? (row.totalPaid / totalSpend) * 100 : 0,
    }));
    const seenPriceChange = new Set<string>();
    const priceChanges = itemVolumePricing
      .filter((row) => {
        if (!row.contractPrice || !row.sgpPrice) return false;
        const key = `${row.vendorName}||${row.itemSku}`;
        if (seenPriceChange.has(key)) return false;
        seenPriceChange.add(key);
        return true;
      })
      .map((row) => ({
        vendorName: row.vendorName,
        itemSku: row.itemSku,
        contractPrice: row.contractPrice,
        sgpPrice: row.sgpPrice,
        variance: row.sgpPrice - row.contractPrice,
        variancePct: row.contractPrice ? ((row.sgpPrice - row.contractPrice) / row.contractPrice) * 100 : 0,
      }))
      .sort((a, b) => Math.abs(b.variancePct) - Math.abs(a.variancePct));
    const spendCategories = new Map<string, number>();
    forecastRows.forEach((row) => {
      const price = Number(priceBySku.get(row.itemSku)?.contractPrice || 0);
      const volume = months.reduce((sum, month) => sum + qtyForMonth(row.actualQty, month), 0);
      const category = row.productionType || 'Uncategorized';
      spendCategories.set(category, (spendCategories.get(category) || 0) + volume * price);
    });

    return NextResponse.json({
      year,
      asOf: latestSnapshot?.snapshotDate.toISOString() || null,
      hasData: Boolean(snapshots.length || payments.length || forecastRows.length),
      catalog,
      itemVolumePricing,
      paymentHistory,
      concentration,
      priceChanges,
      spendByItemCategory: [...spendCategories.entries()]
        .map(([category, spend]) => ({ category, spend }))
        .sort((a, b) => b.spend - a.spend),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to load vendor reports' }, { status: 500 });
  }
}
