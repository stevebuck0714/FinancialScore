import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { assertVendorsForecastAccess } from '@/lib/operations/vendor-monthly-forecast-db';
import { buildMockVendorReportsPayload } from '@/lib/operations/sector-mock-data';
import {
  addMonths,
  buildVendorConcentration,
  currentEstMonthKey,
  resolveVendorConcentrationRange,
  VENDOR_CONCENTRATION_PRESETS,
  type VendorConcentrationBasis,
  type VendorConcentrationPayload,
  type VendorConcentrationPreset,
} from '@/lib/operations/vendor-concentration';

export const dynamic = 'force-dynamic';

const PURCHASE_TYPES = ['BILL', 'PURCHASE', 'VENDOR_CREDIT'];

const monthStart = (monthKey: string) => new Date(`${monthKey}-01T00:00:00.000Z`);

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const companyId = String(params.get('companyId') || '').trim();
    if (!companyId) return NextResponse.json({ error: 'Company ID is required' }, { status: 400 });

    const denied = await assertVendorsForecastAccess(companyId);
    if (denied) return denied;

    const requestedPreset = String(params.get('preset') || 'last6') as VendorConcentrationPreset;
    const preset = VENDOR_CONCENTRATION_PRESETS.some((option) => option.value === requestedPreset)
      ? requestedPreset
      : 'last6';
    const { startMonth, endMonth } = resolveVendorConcentrationRange(preset, {
      startMonth: params.get('startMonth'),
      endMonth: params.get('endMonth'),
    });
    const windowStart = monthStart(startMonth);
    const windowEnd = monthStart(addMonths(endMonth, 1));
    const endIsMonthToDate = endMonth >= currentEstMonthKey();

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { forceOperationalMockData: true, industrySectorCategory: true },
    });
    if (company?.forceOperationalMockData) {
      const mock = buildMockVendorReportsPayload(companyId, company.industrySectorCategory);
      const amounts = new Map<string, number>(
        (mock.concentration || []).map((row: { vendorName: string; spend: number }) => [row.vendorName, Number(row.spend || 0)])
      );
      const payload: VendorConcentrationPayload = {
        basis: 'payments',
        availableBases: ['payments'],
        startMonth,
        endMonth,
        endIsMonthToDate,
        earliestDataMonth: null,
        ...buildVendorConcentration(amounts),
      };
      return NextResponse.json(payload);
    }

    const qboLineCount = await prisma.qboVendorPurchaseLine.count({ where: { companyId } });
    const availableBases: VendorConcentrationBasis[] = qboLineCount > 0 ? ['payments', 'purchases'] : ['payments'];
    const basis: VendorConcentrationBasis =
      params.get('basis') === 'purchases' && availableBases.includes('purchases') ? 'purchases' : 'payments';

    const amountByVendor = new Map<string, number>();
    const nameByVendorKey = new Map<string, string>();
    let earliestDate: Date | null = null;

    if (basis === 'purchases') {
      const [lines, earliest] = await Promise.all([
        prisma.qboVendorPurchaseLine.findMany({
          where: {
            companyId,
            transactionType: { in: PURCHASE_TYPES },
            transactionDate: { gte: windowStart, lt: windowEnd },
          },
          select: { vendorId: true, vendorName: true, amount: true },
        }),
        prisma.qboVendorPurchaseLine.aggregate({
          where: { companyId, transactionType: { in: PURCHASE_TYPES } },
          _min: { transactionDate: true },
        }),
      ]);
      earliestDate = earliest._min.transactionDate;
      lines.forEach((line) => {
        const key = line.vendorId || line.vendorName;
        if (!nameByVendorKey.has(key)) nameByVendorKey.set(key, line.vendorName);
        amountByVendor.set(key, (amountByVendor.get(key) || 0) + Number(line.amount || 0));
      });
    } else {
      const [payments, earliest] = await Promise.all([
        prisma.aPPaymentFact.findMany({
          where: { companyId, paymentDate: { gte: windowStart, lt: windowEnd } },
          select: { vendorId: true, vendorName: true, paidAmountHome: true },
        }),
        prisma.aPPaymentFact.aggregate({ where: { companyId }, _min: { paymentDate: true } }),
      ]);
      earliestDate = earliest._min.paymentDate;
      payments.forEach((payment) => {
        const key = payment.vendorId || payment.vendorName;
        if (!nameByVendorKey.has(key)) nameByVendorKey.set(key, payment.vendorName);
        amountByVendor.set(key, (amountByVendor.get(key) || 0) + Number(payment.paidAmountHome || 0));
      });
    }

    if (qboLineCount > 0 && amountByVendor.size > 0) {
      const vendorMasters = await prisma.qboVendorMaster.findMany({
        where: { companyId, vendorId: { in: [...amountByVendor.keys()] } },
        select: { vendorId: true, vendorName: true },
      });
      vendorMasters.forEach((vendor) => nameByVendorKey.set(vendor.vendorId, vendor.vendorName));
    }

    const amountByVendorName = new Map<string, number>();
    amountByVendor.forEach((amount, key) => {
      const name = nameByVendorKey.get(key) || key;
      amountByVendorName.set(name, (amountByVendorName.get(name) || 0) + amount);
    });

    const payload: VendorConcentrationPayload = {
      basis,
      availableBases,
      startMonth,
      endMonth,
      endIsMonthToDate,
      earliestDataMonth: earliestDate ? earliestDate.toISOString().slice(0, 7) : null,
      ...buildVendorConcentration(amountByVendorName),
    };
    return NextResponse.json(payload);
  } catch (error) {
    console.error('[vendor-reports/concentration] failed', error);
    return NextResponse.json({ error: 'Failed to load vendor concentration' }, { status: 500 });
  }
}
