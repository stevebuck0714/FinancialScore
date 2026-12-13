import prisma from '@/lib/prisma';
import { withPrismaReconnectRetry } from '@/lib/prisma-retry';
import { loadCashProofState } from '@/lib/cash-proof/service';
import type { DisclosureValue } from '@/lib/company/disclosures';
import { loadEbitdaAdjustments } from '@/lib/sde/ebitda-adjustments';
import { SDE_BUCKETS, SDE_LINE_ITEMS } from '@/lib/sde/adjustment-line-items';
import { accountsByLineFromApi, buildQoeAdjustmentSummary } from '@/lib/sde/qoe-adjustment-summary';
import { buildSdeValuationPreviewModel } from '@/lib/sde-valuation-preview-model';
import { estMonthKey, formatEstDate } from '@/lib/time/eastern';
import type { MonthlyDataRow } from '@/app/types';
import {
  buildSbaQoeReport,
  sbaReportPeriods,
  shiftYearMonth,
  type SbaBookMonth,
  type SbaPeriod,
  type SbaPeriodEarnings,
  type SbaQoeReport,
} from './sba-report';

const MONTH_RE = /^\d{4}-\d{2}$/;
const toMonthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

type ManualInputs = Record<string, unknown> & { manualEntryMonths?: Record<string, string>; manualEntryNotes?: Record<string, string> };

/** Latest MonthlyFinancial row per month, the same rows Cash Proof reads. */
async function loadMonthlyRows(companyId: string, startMonth: string, endMonth: string) {
  const [ey, em] = endMonth.split('-').map(Number);
  const rows = await withPrismaReconnectRetry(
    () =>
      prisma.monthlyFinancial.findMany({
        where: {
          companyId,
          monthDate: { gte: new Date(`${startMonth}-01T00:00:00.000Z`), lte: new Date(Date.UTC(ey, em, 0, 23, 59, 59, 999)) },
        },
        orderBy: { createdAt: 'desc' },
      }),
    'sba-qoe-report.monthlyRows',
  );
  const byMonth = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const month = toMonthKey(row.monthDate);
    if (!byMonth.has(month)) byMonth.set(month, row);
  }
  return byMonth;
}

/**
 * A manual adjustment counts in a period when the month it posts to falls in that period; one with no month
 * is a TTM entry. Outside its period the line is zeroed rather than dropped, so name detection stays overridden.
 */
function manualInputsForPeriod(manual: ManualInputs, period: SbaPeriod): ManualInputs {
  const result: ManualInputs = { ...manual };
  const months = manual.manualEntryMonths || {};
  for (const bucket of SDE_BUCKETS) {
    for (const item of SDE_LINE_ITEMS[bucket]) {
      const value = Number(manual[item.key]);
      if (manual[item.key] === undefined || manual[item.key] === null || !value) continue;
      const month = months[item.key];
      const inPeriod = month ? period.months.includes(month) : period.kind === 'TTM';
      if (!inPeriod) result[item.key] = 0;
    }
  }
  return result;
}

async function periodEarnings(
  companyId: string,
  period: SbaPeriod,
  rows: Awaited<ReturnType<typeof loadMonthlyRows>>,
  manual: ManualInputs,
): Promise<SbaPeriodEarnings | null> {
  const monthly = period.months
    .filter((m) => rows.has(m))
    .map((m) => ({ ...rows.get(m)!, month: `${m}-01` }) as unknown as MonthlyDataRow);
  if (monthly.length === 0) return null;
  const adjustments = await loadEbitdaAdjustments(companyId, { asOfMonth: period.months[period.months.length - 1] });
  const assigned: Record<string, Record<string, number>> = {};
  for (const bucket of adjustments.buckets) {
    for (const line of bucket.lineItems) {
      if (line.ownerAmountTotal) (assigned[bucket.bucket] ||= {})[line.key] = line.ownerAmountTotal;
    }
  }
  const manualInputs = manualInputsForPeriod(manual, period);
  const model = buildSdeValuationPreviewModel({
    monthly,
    sdeManualInputs: manualInputs as Record<string, number | undefined>,
    sdeMultiplier: 1,
    industrySectorCategory: null,
    companyIndustrySectorCategory: null,
    customerQualityRecords: [],
    assignedLineItemTotals: assigned,
  });
  if (!model) return null;
  return {
    netIncome: model.ttmNetIncomeAfterTax,
    interest: model.ttmInterest,
    incomeTaxes: model.ttmTaxesAnalysis,
    depreciationAmortization: model.ttmDepreciationOnly + model.ttmAmortizationOnly,
    ebitda: model.ttmEbitdaAnalysis,
    adjustments: buildQoeAdjustmentSummary({
      accountsByLine: accountsByLineFromApi(adjustments.buckets),
      lineValues: model.lineItemValues,
      manualInputs,
    }),
  };
}

export async function loadSbaQoeReport(companyId: string): Promise<SbaQoeReport> {
  const [company, tracker, cashProof, settings, profile] = await Promise.all([
    prisma.company.findUnique({
      where: { id: companyId },
      select: {
        name: true,
        fiscalYearEndMonth: true,
        accountingSystem: true,
        addressStreet: true,
        addressCity: true,
        addressState: true,
        addressZip: true,
      },
    }),
    prisma.qoeEngagementTracker.findUnique({
      where: { companyId },
      include: { lender: true, documentRequirements: { orderBy: { sortOrder: 'asc' } } },
    }),
    loadCashProofState(companyId),
    prisma.$queryRaw<Array<{ sdeManualInputs: unknown }>>`
      SELECT "sdeManualInputs" FROM "ValuationSettings" WHERE "companyId" = ${companyId} LIMIT 1
    `
      .then((found) => found[0] ?? null)
      .catch(() => null),
    prisma.companyProfile.findUnique({ where: { companyId }, select: { disclosures: true } }),
  ]);
  if (!company) throw new Error('Company not found');

  const fiscalYearEndMonth = cashProof.engagement?.fiscalYearEndMonth ?? company.fiscalYearEndMonth ?? 12;
  const ttmEndMonth =
    cashProof.engagement?.periodEndMonth ||
    (tracker?.reviewPeriodEnd && MONTH_RE.test(tracker.reviewPeriodEnd) ? tracker.reviewPeriodEnd : null) ||
    cashProof.latestFinancialMonth ||
    shiftYearMonth(estMonthKey(), -1);
  const { columns, ytd } = sbaReportPeriods(ttmEndMonth, fiscalYearEndMonth);

  const rows = await loadMonthlyRows(companyId, shiftYearMonth(columns[0].months[0], -1), ttmEndMonth);
  const bookMonths: Record<string, SbaBookMonth> = {};
  for (const [month, row] of rows) {
    bookMonths[month] = {
      revenue: row.revenue,
      cogs: row.cogsTotal,
      expense: row.expense,
      payroll: row.payroll,
      rent: row.rent,
      interest: row.interestExpense,
      depreciationAmortization: row.depreciationAmortization,
      incomeTaxes: row.stateIncomeTaxes + row.federalIncomeTaxes,
      inventory: row.inventory,
      receivables: row.ar + row.retainageReceivables,
      payables: row.ap,
    };
  }

  const manual = (settings?.sdeManualInputs && typeof settings.sdeManualInputs === 'object' ? settings.sdeManualInputs : {}) as ManualInputs;
  const earnings: Record<string, SbaPeriodEarnings | null> = {};
  for (const period of columns) earnings[period.key] = await periodEarnings(companyId, period, rows, manual);

  const lender = tracker?.lender;
  const lenderCityLine = [lender?.city, [lender?.state, lender?.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const lenderAddressLines = [lender?.address1, lender?.address2, lenderCityLine].filter((line): line is string => !!String(line || '').trim());
  const dateText = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : null);
  return buildSbaQoeReport({
    reportDate: formatEstDate(new Date()),
    company: {
      name: company.name,
      address: [company.addressStreet, company.addressCity, [company.addressState, company.addressZip].filter(Boolean).join(' ')]
        .filter((part) => String(part || '').trim())
        .join(', ') || null,
      accountingSystem: company.accountingSystem,
    },
    tracker: tracker
      ? {
          engagementType: tracker.engagementType,
          preparedFor: tracker.preparedFor,
          proposedBorrower: tracker.proposedBorrower,
          transactionType: tracker.transactionType,
          businessPurchasePrice: tracker.businessPurchasePrice,
          preparedUnder: tracker.preparedUnder,
          reviewPeriodStart: tracker.reviewPeriodStart,
          reviewPeriodEnd: tracker.reviewPeriodEnd,
          engagementLetterDate: dateText(tracker.engagementLetterDate),
          reportDueDate: dateText(tracker.reportDueDate),
          sbaLoanNumber: tracker.sbaLoanNumber,
          sellerDocumentsComplete: tracker.sellerDocumentsComplete,
          modulesEngaged: tracker.modulesEngaged,
          engagementPartner: tracker.engagementPartner,
          teamLeadName: tracker.teamLeadName,
          accountManagerName: tracker.accountManagerName,
          corelyticsAccountant: tracker.corelyticsAccountant,
          loanOfficerName: tracker.loanOfficerName,
          buyerOrBrokerName: tracker.buyerOrBrokerName,
          lenderName: lender?.name || tracker.lenderName,
          lenderAddress: lenderAddressLines.join(', ') || null,
          lenderAddressLines,
          documentRequirements: tracker.documentRequirements.map((d) => ({
            category: d.category,
            requirement: d.requirement,
            required: d.required,
            status: d.status,
          })),
        }
      : null,
    disclosures:
      profile?.disclosures && typeof profile.disclosures === 'object' && !Array.isArray(profile.disclosures)
        ? (profile.disclosures as Record<string, DisclosureValue>)
        : {},
    periods: columns,
    ytd,
    bookMonths,
    earnings,
    cashProof,
  });
}
