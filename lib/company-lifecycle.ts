import prisma from '@/lib/prisma';

export const COMPANY_DATA_RETENTION_YEARS = 5;

export function retentionDateFrom(start: Date): Date {
  const date = new Date(start);
  date.setUTCFullYear(date.getUTCFullYear() + COMPANY_DATA_RETENTION_YEARS);
  return date;
}

function laterOf(a: Date | null | undefined, b: Date): Date {
  return a && a.getTime() > b.getTime() ? a : b;
}

/**
 * Inactive companies are invisible to every role except Site Admin.
 * Raw SQL keeps access checks working on databases where the migration has not
 * run yet (the column is missing, so no company is treated as inactive).
 */
export async function getInactiveCompanyIds(companyIds: string[]): Promise<Set<string>> {
  const ids = Array.from(new Set(companyIds.filter(Boolean)));
  if (ids.length === 0) return new Set();
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Company"
      WHERE id = ANY(${ids}::text[]) AND "deactivatedAt" IS NOT NULL
    `;
    return new Set(rows.map((row) => row.id));
  } catch (error) {
    console.warn('Inactive company lookup failed; treating companies as active', error);
    return new Set();
  }
}

export async function isCompanyInactive(companyId: string): Promise<boolean> {
  return (await getInactiveCompanyIds([companyId])).has(companyId);
}

/**
 * Consultant removal: detach the company from the consultant, end all user and
 * consultant access, and keep every data row. User rows are never deleted here
 * because deleting a user cascades to the documents and records they uploaded.
 */
export async function deactivateCompany(params: { companyId: string; deactivatedByEmail: string }) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const company = await tx.company.findUnique({
      where: { id: params.companyId },
      select: { id: true, consultantId: true, formerConsultantId: true, dataRetainUntil: true },
    });
    if (!company) return null;

    const dataRetainUntil = laterOf(company.dataRetainUntil, retentionDateFrom(now));
    await tx.company.update({
      where: { id: company.id },
      data: {
        deactivatedAt: now,
        deactivatedByEmail: params.deactivatedByEmail,
        formerConsultantId: company.consultantId ?? company.formerConsultantId,
        consultantId: null,
        dataRetainUntil,
      },
    });
    const revoked = await tx.userCompanyAccess.deleteMany({ where: { companyId: company.id } });

    return {
      companyId: company.id,
      formerConsultantId: company.consultantId,
      dataRetainUntil,
      accessRevoked: revoked.count,
    };
  });
}

/** Start (or extend) the 5-year retention window when a subscription is cancelled. */
export async function startRetentionOnCancellation(companyId: string, cancelledAt: Date) {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { dataRetainUntil: true },
  });
  if (!company) return;
  await prisma.company.update({
    where: { id: companyId },
    data: { dataRetainUntil: laterOf(company.dataRetainUntil, retentionDateFrom(cancelledAt)) },
  });
}
