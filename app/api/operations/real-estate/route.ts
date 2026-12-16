import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import prisma from '@/lib/prisma';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { ensureRealEstateAccountMappingTable } from '@/lib/real-estate/account-mapping-table';
import { ensureRealEstateCashFlowLineTable } from '@/lib/real-estate/cash-flow-line-table';
import { ensureRealEstateWaterfallTables } from '@/lib/real-estate/waterfall-tables';
import { normalizeName } from '@/lib/real-estate/cash-flow-report';
import { buildEntityReportLines } from '@/lib/real-estate/entity-report-lines';
import { buildConsolidatedMonthlyRows, loadConsolidationInput, publishConsolidatedFinancials } from '@/lib/real-estate/consolidated-financials';
import { applyInvestorLedgerCorrections } from '@/lib/real-estate/investor-ledger-corrections';
import { CONSOLIDATED_FINANCIALS_SOURCE, isConsolidatedReportingCompany } from '@/lib/real-estate/consolidated-reporting-companies';
import { ensureRealEstateTaxReconciliationTables } from '@/lib/real-estate/tax-reconciliation-tables';
import { ensureRealEstateStatementNotesTable } from '@/lib/real-estate/statement-notes-table';

export const dynamic = 'force-dynamic';

async function authorize(companyId: string, action: string) {
  const user = await requireAuth();
  if (await validateCompanyAccess(companyId)) return user;
  await auditForbiddenAccess('Company', companyId, action);
  return null;
}

async function ensureTables() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateFinancialLine" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "sourceEntity" TEXT NOT NULL, "legalEntity" TEXT, "reportType" TEXT NOT NULL, "periodEnd" DATE NOT NULL,
      "accountCode" TEXT NOT NULL, "accountName" TEXT NOT NULL, "accountType" TEXT NOT NULL,
      "canonicalAccountCode" TEXT, "amount" NUMERIC(18,2) NOT NULL, "sourceFileName" TEXT,
      "sourceSheetName" TEXT, "sourceRowNumber" INTEGER, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("companyId","sourceEntity","reportType","periodEnd","accountCode")
    )
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE "RealEstateFinancialLine"
    ADD COLUMN IF NOT EXISTS "legalEntity" TEXT
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateInvestor" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "legalName" TEXT NOT NULL, "memberGroup" TEXT, "ownershipPercentage" NUMERIC(9,6),
      "preferredReturnRate" NUMERIC(9,6), "active" BOOLEAN NOT NULL DEFAULT TRUE,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("companyId","legalName")
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateInvestorLedgerEntry" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "investorId" TEXT NOT NULL, "entryType" TEXT NOT NULL, "effectiveDate" DATE NOT NULL,
      "amount" NUMERIC(18,2) NOT NULL, "reference" TEXT, "notes" TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateOccupancySnapshot" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "periodEnd" DATE NOT NULL, "totalUnits" INTEGER NOT NULL, "occupiedUnits" INTEGER NOT NULL,
      "physicalOccupancyPct" NUMERIC(7,4) NOT NULL, "economicOccupancyPct" NUMERIC(7,4),
      "sourceReference" TEXT, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE ("companyId","periodEnd")
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateCashActivity" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "periodEnd" DATE NOT NULL, "activityDate" DATE, "activityType" TEXT NOT NULL,
      "counterparty" TEXT, "description" TEXT, "amount" NUMERIC(18,2) NOT NULL,
      "sourceReference" TEXT NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE ("companyId","sourceReference")
    )
  `);
  await ensureRealEstateCashFlowLineTable();
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateOperationalMetric" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "periodEnd" DATE NOT NULL, "metric" TEXT NOT NULL, "value" NUMERIC(18,4) NOT NULL,
      "unit" TEXT, "sourceReference" TEXT, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE ("companyId","periodEnd","metric")
    )
  `);
}

export async function GET(request: NextRequest) {
  const companyId = String(request.nextUrl.searchParams.get('companyId') || '').trim();
  if (!companyId) return NextResponse.json({ error: 'Company ID is required' }, { status: 400 });
  if (!(await authorize(companyId, 'OPERATIONS_REAL_ESTATE_READ'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    await ensureTables();
    await ensureRealEstateWaterfallTables();
    await ensureRealEstateTaxReconciliationTables();
    await applyInvestorLedgerCorrections(companyId);
    const [allLines, cashFlowLines, investors, occupancy, cashActivities, operationalMetrics, mappings, settingsRows, aliases, taxReturns, taxDepreciationRecords, waterfallDistributionInputs] = await Promise.all([
      prisma.$queryRawUnsafe<any[]>(`SELECT * FROM "RealEstateFinancialLine" WHERE "companyId"=$1 ORDER BY "periodEnd", "accountCode"`, companyId),
      prisma.$queryRawUnsafe<any[]>(
        `SELECT "sourceEntity", to_char("periodEnd", 'YYYY-MM-DD') AS "periodEnd", "lineKey", "lineName", "lineOrder", "amount"::float AS "amount"
         FROM "RealEstateCashFlowLine" WHERE "companyId"=$1 ORDER BY "periodEnd", "lineOrder"`,
        companyId,
      ),
      prisma.$queryRawUnsafe<any[]>(`
        SELECT i.*, COALESCE(jsonb_agg(jsonb_build_object('entryType',e."entryType",'amount',e."amount",'effectiveDate',e."effectiveDate",'reference',e."reference",'notes',e."notes") ORDER BY e."effectiveDate") FILTER (WHERE e.id IS NOT NULL), '[]') AS entries
        FROM "RealEstateInvestor" i LEFT JOIN "RealEstateInvestorLedgerEntry" e ON e."investorId"=i.id
        WHERE i."companyId"=$1 GROUP BY i.id ORDER BY i."legalName"`, companyId),
      prisma.$queryRawUnsafe<any[]>(`SELECT * FROM "RealEstateOccupancySnapshot" WHERE "companyId"=$1 ORDER BY "periodEnd"`, companyId),
      prisma.$queryRawUnsafe<any[]>(`SELECT * FROM "RealEstateCashActivity" WHERE "companyId"=$1 ORDER BY "periodEnd", "activityDate", "counterparty"`, companyId),
      prisma.$queryRawUnsafe<any[]>(`SELECT * FROM "RealEstateOperationalMetric" WHERE "companyId"=$1 ORDER BY "periodEnd", "metric"`, companyId),
      ensureRealEstateAccountMappingTable().then(() => prisma.$queryRawUnsafe<any[]>(
        `SELECT "financialFeed", "accountCode", "targetField", "bookTreatment" FROM "RealEstateAccountMapping" WHERE "companyId"=$1`,
        companyId,
      )),
      prisma.$queryRawUnsafe<any[]>(
        `SELECT to_char("stabilizationDate", 'YYYY-MM-DD') AS "stabilizationDate", "preferredReturnRate"::float AS "preferredReturnRate" FROM "RealEstateWaterfallSettings" WHERE "companyId"=$1`,
        companyId,
      ),
      prisma.$queryRawUnsafe<any[]>(`SELECT "alias", "investorId" FROM "RealEstateInvestorAlias" WHERE "companyId"=$1`, companyId),
      prisma.$queryRawUnsafe<any[]>(
        `SELECT "taxYear", "filingStatus", "sourceDocument", "sourceReference", "coverageStatus", "notes"
         FROM "RealEstateTaxReturn" WHERE "companyId"=$1 ORDER BY "taxYear"`,
        companyId,
      ),
      prisma.$queryRawUnsafe<any[]>(
        `SELECT "taxYear", "assetReference", "taxTreatment", "taxBasis"::float AS "taxBasis",
          to_char("placedInServiceDate", 'YYYY-MM-DD') AS "placedInServiceDate",
          "recoveryPeriodYears"::float AS "recoveryPeriodYears", "convention", "method",
          "deduction"::float AS "deduction", "sourceReference", "confidence", "matchStatus", "notes"
         FROM "RealEstateTaxDepreciationRecord" WHERE "companyId"=$1 ORDER BY "taxYear", "assetReference"`,
        companyId,
      ),
      prisma.$queryRawUnsafe<any[]>(
        `SELECT to_char("effectiveDate", 'YYYY-MM-DD') AS "effectiveDate", "memberLoan"::float AS "memberLoan", "carryForward"
         FROM "RealEstateWaterfallDistribution" WHERE "companyId"=$1 ORDER BY "effectiveDate"`,
        companyId,
      ),
    ]);
    const waterfallSettings = { ...(settingsRows[0] || { stabilizationDate: null, preferredReturnRate: 6 }), distributionInputs: waterfallDistributionInputs };
    const { lines: reportLines, mappings: reportMappings, quickBooksLines, savedQuickBooksMappings, bgahFromQuickBooks } = buildEntityReportLines(allLines, mappings);
    let consolidatedReporting = null;
    let consolidatedBalanceLines = null;
    let consolidatedActivityLines = null;
    let consolidatedNotes = null;
    let consolidatedBookDepreciation = null;
    let statementNotes: any[] = [];
    if (isConsolidatedReportingCompany(companyId)) {
      if (bgahFromQuickBooks) {
        const built = buildConsolidatedMonthlyRows(await loadConsolidationInput(companyId));
        consolidatedBalanceLines = built.balanceLines;
        consolidatedActivityLines = built.activityLines;
        consolidatedNotes = built.notes;
        consolidatedBookDepreciation = built.bookDepreciation;
      }
      await ensureRealEstateStatementNotesTable();
      statementNotes = await prisma.$queryRawUnsafe<any[]>(
        `SELECT "id", "period", "body", "createdBy", "updatedBy", "createdAt", "updatedAt"
         FROM "RealEstateStatementNote" WHERE "companyId"=$1 ORDER BY "period" NULLS FIRST, "createdAt"`,
        companyId,
      );
      const [latest] = await prisma.$queryRawUnsafe<any[]>(
        `SELECT "createdAt", "rawData"->'payload'->'metadata' AS metadata FROM "FinancialRecord"
         WHERE "companyId"=$1 AND "rawData"->>'source'=$2 ORDER BY "createdAt" DESC LIMIT 1`,
        companyId, CONSOLIDATED_FINANCIALS_SOURCE,
      );
      const months: any[] = Array.isArray(latest?.metadata?.months) ? latest.metadata.months : [];
      const latestCombined = [...months].reverse().find((month) => Array.isArray(month.entities) && month.entities.length === 2) || null;
      consolidatedReporting = {
        publishedAt: latest?.createdAt || null,
        firstMonth: months[0]?.month || null,
        lastMonth: months.at(-1)?.month || null,
        partialMonths: Array.isArray(latest?.metadata?.partialMonths) ? latest.metadata.partialMonths : [],
        latestCombinedMonth: latestCombined?.month || null,
        latestUnreconciled: latestCombined?.unreconciled ?? null,
        unmappedSlnAccounts: Number(latest?.metadata?.unmappedSlnAccounts || 0),
      };
    }
    return NextResponse.json({
      consolidatedReporting,
      consolidatedBalanceLines,
      consolidatedActivityLines,
      consolidatedNotes,
      consolidatedBookDepreciation,
      statementNotes,
      lines: reportLines, cashFlowLines, quickBooksLines, quickBooksMappings: savedQuickBooksMappings, bgahSource: bgahFromQuickBooks ? 'QUICKBOOKS' : 'WORKBOOK',
      investors, occupancy, cashActivities, operationalMetrics, mappings: reportMappings, waterfallSettings, aliases,
      taxReturns, taxDepreciationRecords,
    });
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to load real-estate operations', details: String(error?.message || error) }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const companyId = String(body?.companyId || '').trim();
  const kind = String(body?.kind || '').trim();
  if (!companyId || !['occupancy', 'investor', 'ledger-entry', 'waterfall-settings', 'waterfall-distribution', 'distribution-batch', 'publish-consolidated', 'statement-note', 'statement-note-delete'].includes(kind)) {
    return NextResponse.json({ error: 'Company ID and a supported record type are required.' }, { status: 400 });
  }
  const user = await authorize(companyId, 'OPERATIONS_REAL_ESTATE_WRITE');
  if (!user) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    if (kind === 'statement-note' || kind === 'statement-note-delete') {
      if (!isConsolidatedReportingCompany(companyId)) {
        return NextResponse.json({ error: 'Combined statement notes are not enabled for this company.' }, { status: 400 });
      }
      await ensureRealEstateStatementNotesTable();
      const id = String(body.id || '').trim();
      if (kind === 'statement-note-delete') {
        if (!id) return NextResponse.json({ error: 'Note ID is required.' }, { status: 400 });
        await prisma.$executeRawUnsafe('DELETE FROM "RealEstateStatementNote" WHERE "id"=$1 AND "companyId"=$2', id, companyId);
        return NextResponse.json({ ok: true });
      }
      const noteBody = String(body.body || '').trim();
      const period = String(body.period || '').trim() || null;
      if (!noteBody || noteBody.length > 5000 || (period && !/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(period))) {
        return NextResponse.json({ error: 'Enter the note (up to 5,000 characters) and, optionally, a year (YYYY) or month (YYYY-MM).' }, { status: 400 });
      }
      if (id) {
        const updated = await prisma.$executeRawUnsafe(
          `UPDATE "RealEstateStatementNote" SET "body"=$3, "period"=$4, "updatedBy"=$5, "updatedAt"=NOW() WHERE "id"=$1 AND "companyId"=$2`,
          id, companyId, noteBody, period, user.email,
        );
        if (!updated) return NextResponse.json({ error: 'Note was not found for this company.' }, { status: 404 });
      } else {
        await prisma.$executeRawUnsafe(
          `INSERT INTO "RealEstateStatementNote" ("id","companyId","period","body","createdBy","updatedBy","updatedAt") VALUES ($1,$2,$3,$4,$5,$5,NOW())`,
          randomUUID(), companyId, period, noteBody, user.email,
        );
      }
      return NextResponse.json({ ok: true });
    }
    if (kind === 'publish-consolidated') {
      if (!isConsolidatedReportingCompany(companyId)) {
        return NextResponse.json({ error: 'Consolidated financial reporting is not enabled for this company.' }, { status: 400 });
      }
      const result = await publishConsolidatedFinancials(companyId, 'manual');
      return NextResponse.json(result, { status: result.ok ? 200 : 500 });
    }
    await ensureTables();
    if (kind === 'waterfall-settings') {
      await ensureRealEstateWaterfallTables();
      const stabilizationDate = body.stabilizationDate ? String(body.stabilizationDate) : null;
      const preferredReturnRate = Number(body.preferredReturnRate);
      if ((stabilizationDate && !/^\d{4}-\d{2}-\d{2}$/.test(stabilizationDate)) || !Number.isFinite(preferredReturnRate) || preferredReturnRate < 0 || preferredReturnRate > 100) {
        return NextResponse.json({ error: 'Provide a valid Stabilization Date and preferred return rate.' }, { status: 400 });
      }
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateWaterfallSettings" ("companyId","stabilizationDate","preferredReturnRate","updatedAt")
         VALUES ($1,$2::date,$3,NOW())
         ON CONFLICT ("companyId") DO UPDATE SET "stabilizationDate"=EXCLUDED."stabilizationDate","preferredReturnRate"=EXCLUDED."preferredReturnRate","updatedAt"=NOW()`,
        companyId, stabilizationDate, preferredReturnRate,
      );
      return NextResponse.json({ ok: true });
    }
    if (kind === 'waterfall-distribution') {
      await ensureRealEstateWaterfallTables();
      const effectiveDate = String(body.effectiveDate || '');
      const memberLoan = Number(body.memberLoan);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || !Number.isFinite(memberLoan) || memberLoan < 0 || typeof body.carryForward !== 'boolean') {
        return NextResponse.json({ error: 'Provide the distribution date, a member loan amount of zero or more, and Carry Forward.' }, { status: 400 });
      }
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateWaterfallDistribution" ("companyId","effectiveDate","memberLoan","carryForward","updatedAt")
         VALUES ($1,$2::date,$3,$4,NOW())
         ON CONFLICT ("companyId","effectiveDate") DO UPDATE SET "memberLoan"=EXCLUDED."memberLoan","carryForward"=EXCLUDED."carryForward","updatedAt"=NOW()`,
        companyId, effectiveDate, Math.round(memberLoan * 100) / 100, body.carryForward,
      );
      return NextResponse.json({ ok: true });
    }
    if (kind === 'distribution-batch') {
      await ensureRealEstateWaterfallTables();
      const effectiveDate = String(body.effectiveDate || '');
      const reference = String(body.reference || '').trim() || null;
      const lines: Array<{ investorId: string; amount: number; payee: string }> = Array.isArray(body.lines)
        ? body.lines.map((line: any) => ({ investorId: String(line?.investorId || '').trim(), amount: Number(line?.amount), payee: String(line?.payee || '').trim() }))
        : [];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || !lines.length || lines.some((line) => !line.investorId || !Number.isFinite(line.amount) || line.amount <= 0)) {
        return NextResponse.json({ error: 'Provide a distribution date and a member and positive amount for every line.' }, { status: 400 });
      }
      const investorRows = await prisma.$queryRawUnsafe<Array<{ id: string; legalName: string }>>(
        'SELECT "id", "legalName" FROM "RealEstateInvestor" WHERE "companyId"=$1',
        companyId,
      );
      const known = new Map(investorRows.map((row) => [row.id, row.legalName]));
      if (lines.some((line) => !known.has(line.investorId))) {
        return NextResponse.json({ error: 'Every line must be matched to a member of this company.' }, { status: 400 });
      }
      const existing = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT COUNT(*)::int AS count FROM "RealEstateInvestorLedgerEntry" WHERE "companyId"=$1 AND "entryType"='DISTRIBUTION' AND "effectiveDate"=$2::date`,
        companyId, effectiveDate,
      );
      if (existing[0]?.count && !body.replaceExisting) {
        return NextResponse.json({ error: `Distributions are already recorded for ${effectiveDate}.`, existingCount: existing[0].count }, { status: 409 });
      }
      await prisma.$transaction([
        prisma.$executeRawUnsafe(
          `DELETE FROM "RealEstateInvestorLedgerEntry" WHERE "companyId"=$1 AND "entryType"='DISTRIBUTION' AND "effectiveDate"=$2::date`,
          companyId, effectiveDate,
        ),
        ...lines.map((line) => prisma.$executeRawUnsafe(
          `INSERT INTO "RealEstateInvestorLedgerEntry" ("id","companyId","investorId","entryType","effectiveDate","amount","reference","notes","updatedAt")
           VALUES ($1,$2,$3,'DISTRIBUTION',$4::date,$5,$6,$7,NOW())`,
          randomUUID(), companyId, line.investorId, effectiveDate, Math.round(line.amount * 100) / 100, reference,
          line.payee && line.payee !== known.get(line.investorId) ? `${String(reference || '').includes('QuickBooks') ? 'QuickBooks member' : 'Cash flow report payee'}: ${line.payee}` : null,
        )),
        ...lines
          .filter((line) => line.payee && normalizeName(line.payee) !== normalizeName(known.get(line.investorId) || ''))
          .map((line) => prisma.$executeRawUnsafe(
            `INSERT INTO "RealEstateInvestorAlias" ("id","companyId","investorId","alias","updatedAt") VALUES ($1,$2,$3,$4,NOW())
             ON CONFLICT ("companyId","alias") DO UPDATE SET "investorId"=EXCLUDED."investorId","updatedAt"=NOW()`,
            randomUUID(), companyId, line.investorId, line.payee,
          )),
      ]);
      return NextResponse.json({ ok: true, recorded: lines.length });
    }
    if (kind === 'occupancy') {
      const periodEnd = String(body.periodEnd || '');
      const totalUnits = Number(body.totalUnits);
      const occupiedUnits = Number(body.occupiedUnits);
      const economicOccupancyPct = body.economicOccupancyPct == null ? null : Number(body.economicOccupancyPct);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || !Number.isInteger(totalUnits) || totalUnits < 1 || !Number.isInteger(occupiedUnits) || occupiedUnits < 0 || occupiedUnits > totalUnits || (economicOccupancyPct != null && (!Number.isFinite(economicOccupancyPct) || economicOccupancyPct < 0 || economicOccupancyPct > 100))) {
        return NextResponse.json({ error: 'Provide a valid monthly occupancy snapshot.' }, { status: 400 });
      }
      const physicalOccupancyPct = (occupiedUnits / totalUnits) * 100;
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateOccupancySnapshot" ("id","companyId","periodEnd","totalUnits","occupiedUnits","physicalOccupancyPct","economicOccupancyPct","sourceReference","updatedAt")
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,NOW())
         ON CONFLICT ("companyId","periodEnd") DO UPDATE SET "totalUnits"=EXCLUDED."totalUnits","occupiedUnits"=EXCLUDED."occupiedUnits","physicalOccupancyPct"=EXCLUDED."physicalOccupancyPct","economicOccupancyPct"=EXCLUDED."economicOccupancyPct","sourceReference"=EXCLUDED."sourceReference","updatedAt"=NOW()`,
        randomUUID(), companyId, periodEnd, totalUnits, occupiedUnits, physicalOccupancyPct, economicOccupancyPct, String(body.sourceReference || '').trim() || null,
      );
    } else if (kind === 'investor') {
      const legalName = String(body.legalName || '').trim();
      if (!legalName) return NextResponse.json({ error: 'Investor legal name is required.' }, { status: 400 });
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateInvestor" ("id","companyId","legalName","memberGroup","ownershipPercentage","preferredReturnRate","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,NOW())
         ON CONFLICT ("companyId","legalName") DO UPDATE SET "memberGroup"=EXCLUDED."memberGroup","ownershipPercentage"=EXCLUDED."ownershipPercentage","preferredReturnRate"=EXCLUDED."preferredReturnRate","updatedAt"=NOW()`,
        randomUUID(), companyId, legalName, String(body.memberGroup || '').trim() || null,
        body.ownershipPercentage == null ? null : Number(body.ownershipPercentage),
        body.preferredReturnRate == null ? null : Number(body.preferredReturnRate),
      );
    } else {
      const investorId = String(body.investorId || '').trim();
      const effectiveDate = String(body.effectiveDate || '');
      const entryType = String(body.entryType || '').trim();
      const amount = Number(body.amount);
      if (!investorId || !entryType || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || !Number.isFinite(amount)) {
        return NextResponse.json({ error: 'Investor, date, entry type, and amount are required.' }, { status: 400 });
      }
      const investor = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
        'SELECT "id" FROM "RealEstateInvestor" WHERE "id"=$1 AND "companyId"=$2',
        investorId,
        companyId,
      );
      if (!investor.length) return NextResponse.json({ error: 'Investor was not found for this company.' }, { status: 404 });
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateInvestorLedgerEntry" ("id","companyId","investorId","entryType","effectiveDate","amount","reference","notes","updatedAt")
         VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,NOW())`,
        randomUUID(), companyId, investorId, entryType, effectiveDate, amount,
        String(body.reference || '').trim() || null, String(body.notes || '').trim() || null,
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to save real-estate operations data', details: String(error?.message || error) }, { status: 500 });
  }
}
