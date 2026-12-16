import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { resolveCompanyIndustrySectorCategory } from '@/lib/industry-sector-resolver';

type BusinessRow = {
  id: string;
  name: string;
  industrySector: string | null;
  industrySectorCategory: string | null;
  deactivatedAt?: Date | null;
  deactivatedByEmail?: string | null;
  formerConsultantName?: string | null;
  dataRetainUntil?: Date | null;
};

async function loadBusinessRows(): Promise<BusinessRow[]> {
  try {
    return await prisma.$queryRaw<BusinessRow[]>`
      SELECT c.id, c.name, c."industrySector", c."industrySectorCategory",
             c."deactivatedAt", c."deactivatedByEmail", c."dataRetainUntil",
             COALESCE(fc."companyName", fc."fullName") AS "formerConsultantName"
      FROM "Company" c
      LEFT JOIN "Consultant" fc ON fc.id = c."formerConsultantId"
      WHERE c."consultantId" IS NULL
        AND COALESCE(c.name, '') NOT LIKE '% (DELETED)%'
      ORDER BY c.name ASC
    `;
  } catch (error) {
    // Deactivation columns are missing until the retention migration runs.
    console.warn('Site admin businesses: falling back to pre-retention columns', error);
    return prisma.$queryRaw<BusinessRow[]>`
      SELECT id, name, "industrySector", "industrySectorCategory"
      FROM "Company"
      WHERE "consultantId" IS NULL
        AND COALESCE(name, '') NOT LIKE '% (DELETED)%'
      ORDER BY name ASC
    `;
  }
}

export async function GET() {
  try {
    if (process.env.NODE_ENV === 'production') {
      const { requireAuth } = await import('@/lib/tenant-security');
      const context = await requireAuth();
      if (context.role !== 'SITEADMIN') {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
    }

    const rows = await loadBusinessRows();

    return NextResponse.json({
      companies: (rows || []).map((row) => ({
        id: row.id,
        name: row.name,
        industrySector: row.industrySector,
        industrySectorCategory: resolveCompanyIndustrySectorCategory(row),
        consultantId: null,
        isInactive: Boolean(row.deactivatedAt),
        deactivatedAt: row.deactivatedAt ? new Date(row.deactivatedAt).toISOString() : null,
        deactivatedByEmail: row.deactivatedByEmail ?? null,
        formerConsultantName: row.formerConsultantName ?? null,
        dataRetainUntil: row.dataRetainUntil ? new Date(row.dataRetainUntil).toISOString() : null,
      })),
    });
  } catch (error: any) {
    console.error('Failed to load standalone businesses', error);
    return NextResponse.json(
      { error: 'Failed to load standalone businesses', details: error?.message },
      { status: 500 },
    );
  }
}
