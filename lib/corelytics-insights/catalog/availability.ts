import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { getCatalog, HUBSPOT_DATASET_IDS } from './index';
import { isDemoBackedDataset, loadDemoModeSector } from './demo-mode';

function quoteIdentifier(name: string): Prisma.Sql {
  return Prisma.raw(`"${name.replace(/"/g, '""')}"`);
}

/** Dataset ids that have at least one row (or a connected source) for this company. */
export async function loadAvailableDatasetIds(companyId: string): Promise<Set<string>> {
  const catalog = getCatalog();
  const hubSpotIds = new Set(Object.values(HUBSPOT_DATASET_IDS));
  const tables = Array.from(new Set(
    catalog.filter((dataset) => dataset.kind === 'table' && dataset.table && !hubSpotIds.has(dataset.id)).map((dataset) => dataset.table as string)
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
  const [rows, hubSpotDatasets] = await Promise.all([
    prisma.$queryRaw<Array<{ source: string }>>(Prisma.sql`${Prisma.join(probes, ' UNION ALL ')}`),
    prisma.operationalDataset.findMany({
      where: { companyId, datasetKey: { in: ['hubspot.deals', 'hubspot.companies', 'hubspot.contacts', 'hubspot.activities'] }, rowCount: { gt: 0 } },
      select: { datasetKey: true },
    }),
  ]);
  const sources = new Set(rows.map((row) => row.source));
  const availableHubSpot = new Set(hubSpotDatasets.map((dataset) => `hubspot_${dataset.datasetKey.split('.')[1]}`));
  const [operationalDatasets, demoSector] = await Promise.all([
    prisma.operationalDataset.findMany({
      where: { companyId, rowCount: { gt: 0 } },
      select: { datasetKey: true },
    }),
    loadDemoModeSector(companyId),
  ]);

  return new Set(catalog
    .filter((dataset) => {
      if (demoSector !== null && isDemoBackedDataset(dataset)) return true;
      if (dataset.kind === 'financial') return sources.has('financial');
      if (hubSpotIds.has(dataset.id)) return availableHubSpot.has(dataset.id);
      if (dataset.kind === 'table') return Boolean(dataset.table && sources.has(dataset.table));
      return sources.has('bamboohr');
    })
    .map((dataset) => dataset.id)
    .concat(operationalDatasets.map((dataset) => `operational_${dataset.datasetKey.replace(/[^A-Za-z0-9_]/g, '_')}`)));
}
