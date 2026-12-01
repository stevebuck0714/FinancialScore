import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { getCatalog } from './index';

function quoteIdentifier(name: string): Prisma.Sql {
  return Prisma.raw(`"${name.replace(/"/g, '""')}"`);
}

/** Dataset ids that have at least one row (or a connected source) for this company. */
export async function loadAvailableDatasetIds(companyId: string): Promise<Set<string>> {
  const catalog = getCatalog();
  const tables = Array.from(new Set(
    catalog.filter((dataset) => dataset.kind === 'table' && dataset.table).map((dataset) => dataset.table as string)
  ));
  const probes = [
    ...tables.map((table) => Prisma.sql`
      SELECT ${table}::text AS "source"
      WHERE EXISTS (SELECT 1 FROM ${quoteIdentifier(table)} WHERE "companyId" = ${companyId})
    `),
    Prisma.sql`
      SELECT 'financial'::text AS "source"
      WHERE EXISTS (SELECT 1 FROM "MonthlyFinancial" WHERE "companyId" = ${companyId})
    `,
    Prisma.sql`
      SELECT 'bamboohr'::text AS "source"
      WHERE EXISTS (
        SELECT 1 FROM "OperationalSystemConnection"
        WHERE "companyId" = ${companyId} AND "provider" = 'BAMBOOHR'
      )
    `,
  ];
  const rows = await prisma.$queryRaw<Array<{ source: string }>>(Prisma.sql`${Prisma.join(probes, ' UNION ALL ')}`);
  const sources = new Set(rows.map((row) => row.source));

  return new Set(catalog
    .filter((dataset) => {
      if (dataset.kind === 'financial') return sources.has('financial');
      if (dataset.kind === 'table') return Boolean(dataset.table && sources.has(dataset.table));
      return sources.has('bamboohr');
    })
    .map((dataset) => dataset.id));
}
