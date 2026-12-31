import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { CatalogDataset } from '../catalog';
import { quoteIdentifier } from './sql';

export type Freshness = {
  /** When this dataset's data last landed for the company (UTC ISO). */
  dataAsOf: string | null;
  /**
   * Changes whenever the dataset or any company sync changes. Snapshot rows can be
   * updated in place, so the latest sync time is part of the version.
   */
  dataVersion: string;
};

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function datasetDataAsOf(dataset: CatalogDataset, companyId: string): Promise<string | null> {
  if (dataset.demoRows) return iso(`${dataset.demoRows.asOf}T12:00:00.000Z`);
  if (dataset.freshness.kind === 'table_created_at') {
    const rows = await prisma.$queryRaw<Array<{ latest: Date | null }>>(Prisma.sql`
      SELECT MAX("createdAt") AS "latest"
      FROM ${quoteIdentifier(dataset.freshness.table)}
      WHERE "companyId" = ${companyId}
    `);
    return iso(rows[0]?.latest);
  }
  if (dataset.freshness.kind === 'latest_of') {
    const latest = await Promise.all(dataset.freshness.sources.map(async (source) => {
      const rows = await prisma.$queryRaw<Array<{ latest: Date | null }>>(Prisma.sql`
        SELECT MAX(${quoteIdentifier(source.column)}) AS "latest"
        FROM ${quoteIdentifier(source.table)}
        WHERE "companyId" = ${companyId}
      `);
      return iso(rows[0]?.latest);
    }));
    return latest.filter((value): value is string => Boolean(value)).sort().pop() || null;
  }
  if (dataset.freshness.kind === 'financial') {
    const rows = await prisma.$queryRaw<Array<{ latest: Date | null }>>(Prisma.sql`
      SELECT GREATEST(
        (SELECT MAX("createdAt") FROM "MonthlyFinancial" WHERE "companyId" = ${companyId}),
        (SELECT MAX("createdAt") FROM "DailyFinancialSnapshot" WHERE "companyId" = ${companyId})
      ) AS "latest"
    `);
    return iso(rows[0]?.latest);
  }
  if (dataset.freshness.kind === 'operational_dataset') {
    const row = await prisma.operationalDataset.findFirst({
      where: { id: dataset.freshness.datasetId, companyId },
      select: { lastSyncedAt: true, updatedAt: true },
    });
    return iso(row?.lastSyncedAt || row?.updatedAt);
  }
  const rows = await prisma.$queryRaw<Array<{ latest: Date | null }>>(Prisma.sql`
    SELECT MAX("lastSyncAt") AS "latest"
    FROM "OperationalSystemConnection"
    WHERE "companyId" = ${companyId}
      AND "provider" = 'BAMBOOHR'
  `);
  return iso(rows[0]?.latest);
}

async function companySyncVersion(companyId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ latest: Date | null }>>(Prisma.sql`
    SELECT GREATEST(
      (SELECT MAX("lastSyncAt") FROM "AccountingConnection" WHERE "companyId" = ${companyId}),
      (SELECT MAX("lastSyncAt") FROM "OperationalSystemConnection" WHERE "companyId" = ${companyId})
    ) AS "latest"
  `);
  return iso(rows[0]?.latest);
}

export async function loadFreshness(dataset: CatalogDataset, companyId: string): Promise<Freshness> {
  const [dataAsOf, syncVersion] = await Promise.all([
    datasetDataAsOf(dataset, companyId),
    companySyncVersion(companyId),
  ]);
  return {
    dataAsOf,
    dataVersion: `${dataAsOf || 'none'}|${syncVersion || 'none'}`,
  };
}
