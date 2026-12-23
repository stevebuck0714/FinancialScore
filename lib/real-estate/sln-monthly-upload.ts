/**
 * Loads the SLN (S.L. Nusbaum) monthly package for Benn's Grant from uploaded files:
 * - Income Statement with Budget Comparison (actuals, budget and its Cash Flow Summary)
 * - Balance Sheet
 * - Monthly packet PDF (OneSite occupancy summary; aggregate counts only)
 * - VHDA Monthly Operating Summary workbook (apartment and lender metrics)
 * - Cash tracker workbook (receipts, owner funding and disbursements by month sheet)
 * Any other file (for example the VHDA mortgage statement) is kept as a document only.
 * Tenant-, resident- and employee-level rows are never stored.
 */
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import prisma from '@/lib/prisma';
import { ensureRealEstateCashFlowLineTable } from '@/lib/real-estate/cash-flow-line-table';
import {
  monthEndDate, numberValue, periodFromReport, slnActivityLines, slnBalanceLines, slnCashFlowLines, slnLegalEntity,
  statementKind, text, type SlnStatementKind,
} from '@/lib/real-estate/sln-statement-parser';

export { SLN_MONTHLY_FINANCIALS_LABEL, SLN_MONTHLY_FINANCIALS_SOURCE_CODE } from '@/lib/real-estate/sln-monthly-source';

export type SlnFileKind = 'INCOME_STATEMENT' | 'BALANCE_SHEET' | 'PACKET' | 'VHDA_OPERATING_SUMMARY' | 'CASH_TRACKER' | 'DOCUMENT_ONLY';

export const SLN_FILE_KIND_LABELS: Record<SlnFileKind, string> = {
  INCOME_STATEMENT: 'Income Statement',
  BALANCE_SHEET: 'Balance Sheet',
  PACKET: 'Monthly packet',
  VHDA_OPERATING_SUMMARY: 'VHDA Operating Summary',
  CASH_TRACKER: 'Cash tracker',
  DOCUMENT_ONLY: 'Saved, not read',
};

export type SlnUploadFile = { fileName: string; contentType?: string | null; data: ArrayBuffer };

export type SlnFileResult = {
  fileName: string;
  kind: SlnFileKind;
  ok: boolean;
  months: string[];
  detail: string;
};

type Statement = { kind: SlnStatementKind; fileName: string; sheet: string; rows: unknown[][] };
type SheetRows = { sheet: string; rows: unknown[][] };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const monthOfPeriod = (periodEnd: string) => periodEnd.slice(0, 7);
const periodEndOfMonth = (month: string) => monthEndDate(Number(month.slice(0, 4)), Number(month.slice(5, 7)));

function readSheets(data: ArrayBuffer): SheetRows[] {
  const workbook = XLSX.read(new Uint8Array(data), { type: 'array', cellDates: true });
  return workbook.SheetNames.map((sheet) => ({
    sheet,
    rows: XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheet], { header: 1, defval: null, raw: true }),
  }));
}

function parseDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') {
    const date = XLSX.SSF.parse_date_code(value);
    if (date) return `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`;
  }
  if (typeof value !== 'string' || !/\d{1,4}[/-]\d{1,2}[/-]\d{1,4}/.test(value)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString().slice(0, 10);
}

function vhdaPeriod(rows: unknown[][]): string | null {
  const monthRow = rows.find((row) => text(row[1]) === 'Reporting Month:');
  const yearRow = rows.find((row) => text(row[5]) === 'Reporting Year:');
  const month = numberValue(monthRow?.[2]);
  const year = numberValue(yearRow?.[6]);
  if (!month || !year || month < 1 || month > 12) return null;
  return monthEndDate(year, month);
}

/** Cash tracker sheets are named for their month, for example "Sept 2026". */
function trackerSheetPeriod(sheetName: string): string | null {
  const match = sheetName.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*'?(\d{4}|\d{2})\b/i);
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase()) + 1;
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2]);
  return monthEndDate(year, month);
}

/** The packet file name carries the period, for example 488400-202610_Benn_s Grant.pdf. */
function packetPeriod(fileName: string): string | null {
  const match = fileName.match(/(?:^|\D)(20\d\d)(0[1-9]|1[0-2])(?:\D|$)/);
  return match ? monthEndDate(Number(match[1]), Number(match[2])) : null;
}

function looksLikePerson(name: string): boolean {
  const normalized = name.replace(/[.,]/g, '').trim();
  return /^[A-Z][a-z]+(?: [A-Z][a-z]+){1,2}$/.test(normalized)
    && !/\b(inc|llc|ltd|corp|company|co|group|realty|services|supply|energy|bank)\b/i.test(normalized);
}

/** Full PDF text; the OneSite occupancy summary is near the end of a long packet. */
async function readPdfText(data: ArrayBuffer): Promise<string> {
  // pdf-parse is pinned to the v1 CJS API (see lib/company-documents/extract-text.ts).
  const mod = (await import('pdf-parse')) as unknown as { default?: unknown };
  const pdfParse = (typeof mod.default === 'function' ? mod.default : mod) as (buffer: Buffer) => Promise<{ text?: string }>;
  try {
    return String((await pdfParse(Buffer.from(data))).text || '');
  } catch {
    return '';
  }
}

function packetOccupancy(pdfText: string) {
  const flat = pdfText.replace(/\s+/g, ' ');
  const match = flat.match(/Total\s+(\d{2,3})\s+([\d.]+)\s+%\s+.{0,300}?Vacant\s+.{0,300}?(\d{2,3})\s+Occupied Unit Count/i);
  if (!match) return null;
  const totalUnits = Number(match[1]);
  const occupiedUnits = Number(match[3]);
  if (!Number.isInteger(totalUnits) || !Number.isInteger(occupiedUnits) || totalUnits < 1 || occupiedUnits < 0 || occupiedUnits > totalUnits) return null;
  const movement = flat.match(/Moves\/Transfers\s+\w+\s+In\s+\w+\s+Out\s+(\d+)\s+(\d+)/i);
  return { totalUnits, occupiedUnits, moveOuts: movement ? Number(movement[2]) : null };
}

export async function ensureRealEstateOperatingTables() {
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
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "RealEstateOperationalMetric" (
      "id" TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text, "companyId" TEXT NOT NULL,
      "periodEnd" DATE NOT NULL, "metric" TEXT NOT NULL, "value" NUMERIC(18,4) NOT NULL,
      "unit" TEXT, "sourceReference" TEXT, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE ("companyId","periodEnd","metric")
    )
  `);
  await ensureRealEstateCashFlowLineTable();
}

async function upsertMetric(companyId: string, periodEnd: string, metric: string, value: number, unit: string, sourceReference: string) {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "RealEstateOperationalMetric" ("id","companyId","periodEnd","metric","value","unit","sourceReference","updatedAt")
     VALUES ($1,$2,$3::date,$4,$5,$6,$7,NOW())
     ON CONFLICT ("companyId","periodEnd","metric") DO UPDATE SET "value"=EXCLUDED."value","unit"=EXCLUDED."unit","sourceReference"=EXCLUDED."sourceReference","updatedAt"=NOW()`,
    randomUUID(), companyId, periodEnd, metric, value, unit, sourceReference,
  );
}

async function upsertOccupancy(companyId: string, periodEnd: string, totalUnits: number, occupiedUnits: number, sourceReference: string) {
  await prisma.$executeRawUnsafe(
    `INSERT INTO "RealEstateOccupancySnapshot" ("id","companyId","periodEnd","totalUnits","occupiedUnits","physicalOccupancyPct","economicOccupancyPct","sourceReference","updatedAt")
     VALUES ($1,$2,$3::date,$4,$5,$6,NULL,$7,NOW())
     ON CONFLICT ("companyId","periodEnd") DO UPDATE SET "totalUnits"=EXCLUDED."totalUnits","occupiedUnits"=EXCLUDED."occupiedUnits","physicalOccupancyPct"=EXCLUDED."physicalOccupancyPct","sourceReference"=EXCLUDED."sourceReference","updatedAt"=NOW()`,
    randomUUID(), companyId, periodEnd, totalUnits, occupiedUnits, (occupiedUnits / totalUnits) * 100, sourceReference,
  );
}

/** Replaces the SLN income statement, budget, cash flow and balance sheet lines for each month loaded. */
async function loadStatements(companyId: string, statementsByMonth: Map<string, Statement[]>) {
  const results = new Map<Statement, string>();
  const insertLine = (db: typeof prisma, periodEnd: string, statement: Statement, reportType: string, line: { accountCode: string; accountName: string; accountType: string; row: number }, amount: number) =>
    db.$executeRawUnsafe(
      `INSERT INTO "RealEstateFinancialLine"
        ("id","companyId","sourceEntity","legalEntity","reportType","periodEnd","accountCode","accountName","accountType","amount","sourceFileName","sourceSheetName","sourceRowNumber","updatedAt")
       VALUES ($1,$2,'SLN',$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,NOW())`,
      randomUUID(), companyId, slnLegalEntity(line.accountName), reportType, periodEnd, line.accountCode, line.accountName,
      line.accountType, amount, statement.fileName, statement.sheet, line.row,
    );

  for (const [month, statements] of [...statementsByMonth.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const income = statements.find((statement) => statement.kind === 'ACTIVITY');
    const balance = statements.find((statement) => statement.kind === 'BALANCE');
    const activity = income ? slnActivityLines(income.rows) : [];
    const cashFlow = income ? slnCashFlowLines(income.rows) : [];
    const balances = balance ? slnBalanceLines(balance.rows) : [];
    if (income && !activity.length) throw new Error(`No account lines were found in ${income.fileName}.`);
    if (balance && !balances.length) throw new Error(`No account lines were found in ${balance.fileName}.`);
    const periodEnd = periodEndOfMonth(month);

    await prisma.$transaction(async (tx) => {
      const db = tx as unknown as typeof prisma;
      if (income) {
        await db.$executeRawUnsafe(
          `DELETE FROM "RealEstateFinancialLine" WHERE "companyId"=$1 AND "sourceEntity"='SLN' AND "periodEnd"=$2::date
             AND "reportType" IN ('ACTIVITY','ACTIVITY_BUDGET') AND "accountCode" LIKE 'sln\\_%'`,
          companyId, periodEnd,
        );
        await db.$executeRawUnsafe(`DELETE FROM "RealEstateCashFlowLine" WHERE "companyId"=$1 AND "sourceEntity"='SLN' AND "periodEnd"=$2::date`, companyId, periodEnd);
        for (const line of activity) {
          await insertLine(db, periodEnd, income, 'ACTIVITY', line, line.actual);
          if (line.budget !== null) await insertLine(db, periodEnd, income, 'ACTIVITY_BUDGET', line, line.budget);
        }
        for (const line of cashFlow) {
          await db.$executeRawUnsafe(
            `INSERT INTO "RealEstateCashFlowLine"
              ("id","companyId","sourceEntity","periodEnd","lineKey","lineName","lineOrder","amount","budgetAmount","sourceFileName","sourceSheetName","sourceRowNumber","updatedAt")
             VALUES ($1,$2,'SLN',$3::date,$4,$5,$6,$7,$8,$9,$10,$11,NOW())`,
            randomUUID(), companyId, periodEnd, line.lineKey, line.lineName, line.lineOrder, line.actual, line.budget,
            income.fileName, income.sheet, line.row,
          );
        }
      }
      if (balance) {
        await db.$executeRawUnsafe(
          `DELETE FROM "RealEstateFinancialLine" WHERE "companyId"=$1 AND "sourceEntity"='SLN' AND "periodEnd"=$2::date
             AND "reportType"='BALANCE' AND "accountCode" LIKE 'sln\\_%'`,
          companyId, periodEnd,
        );
        for (const line of balances) await insertLine(db, periodEnd, balance, 'BALANCE', line, line.amount);
      }
    }, { maxWait: 20_000, timeout: 120_000 });

    if (income) results.set(income, `${activity.length} income statement lines, ${cashFlow.length} cash flow lines`);
    if (balance) results.set(balance, `${balances.length} balance sheet lines`);
  }
  return results;
}

async function loadVhdaSummary(companyId: string, fileName: string, sheets: SheetRows[]) {
  const labels: Record<string, { metric: string; unit: string }> = {
    'A. Total Rental Income Potential at 100% Occupancy': { metric: 'rental_income_potential', unit: 'USD' },
    'B. Vacancies': { metric: 'vacancy_loss', unit: 'USD' },
    'C. Concessions': { metric: 'concessions', unit: 'USD' },
    'D. Accounts Receivable -- Tenant': { metric: 'tenant_accounts_receivable', unit: 'USD' },
    'A. Operating Account': { metric: 'operating_account_balance', unit: 'USD' },
    'B. Petty Cash': { metric: 'petty_cash_balance', unit: 'USD' },
    'C. Other Accounts': { metric: 'other_cash_balance', unit: 'USD' },
    'Cash Balance': { metric: 'cash_balance', unit: 'USD' },
    'A. Receipts from Reserve Accounts': { metric: 'reserve_receipts', unit: 'USD' },
    'B. Receipts from Insurance Claims': { metric: 'insurance_claim_receipts', unit: 'USD' },
    'C. Receipts from Owner (aka: Owner Advances)': { metric: 'owner_advances_received', unit: 'USD' },
    'D. Repayment of Owner Advances': { metric: 'owner_advance_repayments', unit: 'USD' },
    'E. Distributions to Owner': { metric: 'owner_distributions', unit: 'USD' },
    'A. Trade Payables': { metric: 'trade_payables', unit: 'USD' },
    'B. Management Agent Payables': { metric: 'management_agent_payables', unit: 'USD' },
    'C. Owner Advances': { metric: 'owner_advances_payable', unit: 'USD' },
    'A. Number of Occupied Units': { metric: 'occupied_units', unit: 'units' },
    'B. Number of Rent-Free Units': { metric: 'rent_free_units', unit: 'units' },
    'C. Number of Vacant Units Pre-Leased': { metric: 'vacant_preleased_units', unit: 'units' },
    'D. Number of Vacant Units Not-Leased': { metric: 'vacant_unleased_units', unit: 'units' },
    'Total Units in Property (Sum of A thru D above)': { metric: 'total_units', unit: 'units' },
    'E. Total Number of Move-outs During Reporting Month': { metric: 'move_outs', unit: 'units' },
  };
  const months: string[] = [];
  let metrics = 0;
  for (const { sheet, rows } of sheets) {
    const periodEnd = vhdaPeriod(rows);
    if (!periodEnd) continue;
    const values = new Map<string, number>();
    for (let index = 0; index < rows.length; index += 1) {
      const definition = labels[text(rows[index][0])];
      const value = numberValue(rows[index][5]);
      if (!definition || value === null) continue;
      values.set(definition.metric, value);
      await upsertMetric(companyId, periodEnd, definition.metric, value, definition.unit, `${fileName}#${sheet}:R${index + 1}`);
      metrics += 1;
    }
    const totalUnits = values.get('total_units');
    const occupiedUnits = values.get('occupied_units');
    if (totalUnits && occupiedUnits !== undefined) await upsertOccupancy(companyId, periodEnd, totalUnits, occupiedUnits, fileName);
    months.push(monthOfPeriod(periodEnd));
  }
  return { months, detail: `${metrics} operating metrics` };
}

async function loadPacket(companyId: string, fileName: string, periodEnd: string, occupancy: NonNullable<ReturnType<typeof packetOccupancy>>) {
  const [existing] = await prisma.$queryRawUnsafe<Array<{ sourceReference: string | null }>>(
    `SELECT "sourceReference" FROM "RealEstateOccupancySnapshot" WHERE "companyId"=$1 AND "periodEnd"=$2::date`,
    companyId, periodEnd,
  );
  // The structured VHDA workbook is more authoritative than packet text.
  if (/vhda/i.test(existing?.sourceReference || '')) {
    return `Occupancy already loaded from the VHDA Operating Summary (${occupancy.occupiedUnits} of ${occupancy.totalUnits} units in the packet)`;
  }
  await upsertOccupancy(companyId, periodEnd, occupancy.totalUnits, occupancy.occupiedUnits, fileName);
  if (occupancy.moveOuts !== null) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "RealEstateOperationalMetric" ("id","companyId","periodEnd","metric","value","unit","sourceReference","updatedAt")
       VALUES ($1,$2,$3::date,'move_outs',$4,'units',$5,NOW())
       ON CONFLICT ("companyId","periodEnd","metric") DO UPDATE SET "value"=EXCLUDED."value","sourceReference"=EXCLUDED."sourceReference","updatedAt"=NOW()
       WHERE "RealEstateOperationalMetric"."sourceReference" !~* 'vhda'`,
      randomUUID(), companyId, periodEnd, occupancy.moveOuts, fileName,
    );
  }
  return `${occupancy.occupiedUnits} of ${occupancy.totalUnits} units occupied${occupancy.moveOuts !== null ? `, ${occupancy.moveOuts} move-outs` : ''}`;
}

/** Each month sheet replaces that month's cash activity, so a later year-to-date tracker supersedes earlier ones. */
async function loadCashTracker(companyId: string, fileName: string, sheets: SheetRows[]) {
  const months: string[] = [];
  let activityCount = 0;
  for (const { sheet, rows } of sheets) {
    const periodEnd = trackerSheetPeriod(sheet);
    if (!periodEnd) continue;
    const activities: Array<{ activityDate: string | null; activityType: string; counterparty: string; description: string | null; amount: number; sourceReference: string }> = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      const counterparty = text(row[1]);
      const activityDate = parseDate(row[0]);
      for (const [column, baseType] of [[2, 'CASH_RECEIPT'], [3, 'OWNER_FUNDING'], [5, 'CASH_DISBURSEMENT']] as const) {
        const sourceAmount = numberValue(row[column]);
        if (sourceAmount === null || sourceAmount === 0 || !counterparty || looksLikePerson(counterparty)) continue;
        const activityType = baseType === 'CASH_RECEIPT' && /onesite|tenant/i.test(counterparty) ? 'TENANT_RECEIPT' : baseType;
        activities.push({
          activityDate,
          activityType,
          counterparty,
          description: text(row[9]) || null,
          amount: baseType === 'CASH_DISBURSEMENT' ? -Math.abs(sourceAmount) : sourceAmount,
          sourceReference: `${fileName}#${sheet}:R${index + 1}:C${column}`,
        });
      }
    }
    const balance = numberValue(rows[5]?.[7]);
    if (!activities.length && balance === null) continue;
    await prisma.$transaction(async (tx) => {
      const db = tx as unknown as typeof prisma;
      await db.$executeRawUnsafe(`DELETE FROM "RealEstateCashActivity" WHERE "companyId"=$1 AND "periodEnd"=$2::date`, companyId, periodEnd);
      for (const activity of activities) {
        await db.$executeRawUnsafe(
          `INSERT INTO "RealEstateCashActivity" ("id","companyId","periodEnd","activityDate","activityType","counterparty","description","amount","sourceReference","updatedAt")
           VALUES ($1,$2,$3::date,$4::date,$5,$6,$7,$8,$9,NOW())
           ON CONFLICT ("companyId","sourceReference") DO UPDATE SET "periodEnd"=EXCLUDED."periodEnd","activityDate"=EXCLUDED."activityDate","activityType"=EXCLUDED."activityType","counterparty"=EXCLUDED."counterparty","description"=EXCLUDED."description","amount"=EXCLUDED."amount","updatedAt"=NOW()`,
          randomUUID(), companyId, periodEnd, activity.activityDate, activity.activityType, activity.counterparty, activity.description, activity.amount, activity.sourceReference,
        );
      }
    }, { maxWait: 20_000, timeout: 120_000 });
    if (balance !== null) await upsertMetric(companyId, periodEnd, 'cash_tracker_ending_balance', balance, 'USD', `${fileName}#${sheet}:R6`);
    activityCount += activities.length;
    months.push(monthOfPeriod(periodEnd));
  }
  return { months, detail: `${activityCount} cash activity lines` };
}

/** Apartment metrics derived from the SLN statements; metrics loaded from a VHDA summary are left alone. */
async function deriveOperatingMetrics(companyId: string, months: string[]) {
  const normalize = (value: unknown) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const month of months) {
    const periodEnd = periodEndOfMonth(month);
    const lines = await prisma.$queryRawUnsafe<Array<{ reportType: string; accountCode: string; accountName: string; amount: number }>>(
      `SELECT "reportType","accountCode","accountName","amount"::float AS "amount" FROM "RealEstateFinancialLine"
       WHERE "companyId"=$1 AND "sourceEntity"='SLN' AND "periodEnd"=$2::date AND "reportType" IN ('ACTIVITY','BALANCE')`,
      companyId, periodEnd,
    );
    const sum = (test: (name: string) => boolean, reportType: string, absolute = false) => {
      const matches = lines.filter((line) => line.reportType === reportType && test(normalize(line.accountName)));
      // Numeric codes are the approved 2026 ledger; workbook codes are used when a month has none.
      const approved = matches.filter((line) => !String(line.accountCode).startsWith('sln_'));
      return (approved.length ? approved : matches).reduce((total, line) => total + (absolute ? Math.abs(Number(line.amount)) : Number(line.amount)), 0);
    };
    const metrics: Array<[string, number]> = [
      ['rental_income_potential', sum((name) => name === 'grosspotentialrent', 'ACTIVITY')],
      ['vacancy_loss', sum((name) => name === 'lessvacancies', 'ACTIVITY', true)],
      ['concessions', sum((name) => ['modelsemployeeconcessio', 'modelsemployeeconcession', 'onetimerentconcession'].includes(name), 'ACTIVITY', true)],
      ['tenant_accounts_receivable', sum((name) => name === 'accountsreceivablerentprepaidrent', 'BALANCE', true)],
      ['trade_payables', sum((name) => name === 'acctpayableoperating' || name === 'accountpayableother', 'BALANCE', true)],
    ];
    const source = `Derived from SLN financial statements for ${periodEnd}`;
    for (const [metric, value] of metrics.filter(([, amount]) => amount !== 0)) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "RealEstateOperationalMetric" ("id","companyId","periodEnd","metric","value","unit","sourceReference","updatedAt")
         VALUES ($1,$2,$3::date,$4,$5,'USD',$6,NOW())
         ON CONFLICT ("companyId","periodEnd","metric") DO UPDATE SET "value"=EXCLUDED."value","unit"=EXCLUDED."unit","sourceReference"=EXCLUDED."sourceReference","updatedAt"=NOW()
         WHERE "RealEstateOperationalMetric"."sourceReference" LIKE 'Derived from SLN financial statements%'`,
        randomUUID(), companyId, periodEnd, metric, value, source,
      );
    }
  }
}

export class SlnUploadError extends Error {}

type PlannedFile =
  | { file: SlnUploadFile; kind: 'INCOME_STATEMENT' | 'BALANCE_SHEET'; statements: Statement[] }
  | { file: SlnUploadFile; kind: 'VHDA_OPERATING_SUMMARY' | 'CASH_TRACKER'; sheets: SheetRows[] }
  | { file: SlnUploadFile; kind: 'PACKET'; periodEnd: string; occupancy: NonNullable<ReturnType<typeof packetOccupancy>> }
  | { file: SlnUploadFile; kind: 'DOCUMENT_ONLY'; detail: string };

/**
 * Reads and classifies every file without writing anything. With `month` set, statements and
 * packets must be for that month; without it, each file loads into the month printed on it.
 */
export async function planSlnMonthlyFiles(files: SlnUploadFile[], month: string | null) {
  const planned: PlannedFile[] = [];
  const statementsByMonth = new Map<string, Statement[]>();

  for (const file of files) {
    const isPdf = /\.pdf$/i.test(file.fileName) || /pdf/i.test(file.contentType || '');
    if (isPdf) {
      const pdfText = await readPdfText(file.data);
      const occupancy = pdfText ? packetOccupancy(pdfText) : null;
      if (!occupancy) {
        planned.push({ file, kind: 'DOCUMENT_ONLY', detail: pdfText ? 'No occupancy summary in this PDF; saved to documents only.' : 'No readable text in this PDF; saved to documents only.' });
        continue;
      }
      const filePeriod = packetPeriod(file.fileName);
      if (month && filePeriod && monthOfPeriod(filePeriod) !== month) throw new SlnUploadError(`${file.fileName} is for ${monthOfPeriod(filePeriod)}, not ${month}.`);
      const periodEnd = filePeriod || (month ? periodEndOfMonth(month) : null);
      if (!periodEnd) throw new SlnUploadError(`${file.fileName} does not show which month it is for. Choose the month and load it on its own.`);
      planned.push({ file, kind: 'PACKET', periodEnd, occupancy });
      continue;
    }

    let sheets: SheetRows[];
    try {
      sheets = readSheets(file.data);
    } catch {
      throw new SlnUploadError(`${file.fileName} could not be read as an Excel workbook.`);
    }
    if (sheets.some(({ rows }) => vhdaPeriod(rows))) {
      planned.push({ file, kind: 'VHDA_OPERATING_SUMMARY', sheets });
      continue;
    }
    const statements = sheets.flatMap(({ sheet, rows }) => {
      const kind = statementKind(file.fileName, rows);
      return kind ? [{ kind, fileName: file.fileName, sheet, rows }] : [];
    });
    if (statements.length) {
      for (const statement of statements) {
        const reportMonth = periodFromReport(statement.rows)?.slice(0, 7) || null;
        if (month && reportMonth && reportMonth !== month) throw new SlnUploadError(`${file.fileName} is for ${reportMonth}, not ${month}.`);
        const statementMonth = month || reportMonth;
        if (!statementMonth) throw new SlnUploadError(`${file.fileName} does not show which month it is for. Choose the month and load it on its own.`);
        const forMonth = statementsByMonth.get(statementMonth) || [];
        if (forMonth.some((existing) => existing.kind === statement.kind)) {
          throw new SlnUploadError(`Upload one Income Statement and one Balance Sheet at most for ${statementMonth}.`);
        }
        statementsByMonth.set(statementMonth, [...forMonth, statement]);
      }
      planned.push({ file, kind: statements[0].kind === 'ACTIVITY' ? 'INCOME_STATEMENT' : 'BALANCE_SHEET', statements });
    } else if (/cash\s*tracker/i.test(file.fileName) && sheets.some(({ sheet }) => trackerSheetPeriod(sheet))) {
      planned.push({ file, kind: 'CASH_TRACKER', sheets });
    } else {
      planned.push({ file, kind: 'DOCUMENT_ONLY', detail: 'Not an SLN statement, VHDA Operating Summary or cash tracker; saved to documents only.' });
    }
  }
  for (const statement of [...statementsByMonth.values()].flat()) {
    const lineCount = statement.kind === 'ACTIVITY' ? slnActivityLines(statement.rows).length : slnBalanceLines(statement.rows).length;
    if (!lineCount) throw new SlnUploadError(`No account lines were found in ${statement.fileName}.`);
  }
  return { planned, statementsByMonth };
}

/**
 * Classifies and loads every file. Validation runs before anything is written,
 * so a rejected upload changes nothing.
 */
export async function loadSlnMonthlyFiles(params: { companyId: string; files: SlnUploadFile[]; month?: string | null }) {
  const { companyId } = params;
  const { planned, statementsByMonth } = await planSlnMonthlyFiles(params.files, params.month || null);

  await ensureRealEstateOperatingTables();
  const statementResults = await loadStatements(companyId, statementsByMonth);
  const results: SlnFileResult[] = [];
  // VHDA before packets, so the more authoritative VHDA occupancy is in place first.
  const order: SlnFileKind[] = ['INCOME_STATEMENT', 'BALANCE_SHEET', 'VHDA_OPERATING_SUMMARY', 'PACKET', 'CASH_TRACKER', 'DOCUMENT_ONLY'];
  for (const item of [...planned].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
    const fileName = item.file.fileName;
    if (item.kind === 'INCOME_STATEMENT' || item.kind === 'BALANCE_SHEET') {
      const months = [...new Set(item.statements.map((statement) => [...statementsByMonth.entries()].find(([, list]) => list.includes(statement))?.[0]).filter((value): value is string => Boolean(value)))];
      results.push({ fileName, kind: item.kind, ok: true, months, detail: item.statements.map((statement) => statementResults.get(statement)).filter(Boolean).join('; ') });
    } else if (item.kind === 'VHDA_OPERATING_SUMMARY') {
      const loaded = await loadVhdaSummary(companyId, fileName, item.sheets);
      results.push({ fileName, kind: item.kind, ok: true, ...loaded });
    } else if (item.kind === 'PACKET') {
      results.push({ fileName, kind: item.kind, ok: true, months: [monthOfPeriod(item.periodEnd)], detail: await loadPacket(companyId, fileName, item.periodEnd, item.occupancy) });
    } else if (item.kind === 'CASH_TRACKER') {
      const loaded = await loadCashTracker(companyId, fileName, item.sheets);
      results.push({ fileName, kind: item.kind, ok: true, ...loaded });
    } else if (item.kind === 'DOCUMENT_ONLY') {
      results.push({ fileName, kind: item.kind, ok: true, months: [], detail: item.detail });
    }
  }

  const statementMonths = [...statementsByMonth.keys()].sort();
  if (statementMonths.length) await deriveOperatingMetrics(companyId, statementMonths);
  return { results, statementMonths };
}
