import prisma from '@/lib/prisma';
import { MOCK_SNAPSHOT_TABLES } from '@/lib/operations/sector-mock-data';
import { getCompanySectorCategory } from '@/lib/operational-data/sources/common';
import { formatEstDate } from '@/lib/time/eastern';
import type { CatalogDataset } from './types';

/** Sector of a company in Force Demo Mode, or null when it reports on its own data. */
export async function loadDemoModeSector(companyId: string): Promise<string | null> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { forceOperationalMockData: true } });
  if (company?.forceOperationalMockData !== true) return null;
  return getCompanySectorCategory(companyId);
}

export function isDemoBackedDataset(dataset: CatalogDataset): boolean {
  return dataset.kind === 'table' && !dataset.scope && Boolean(dataset.table && MOCK_SNAPSHOT_TABLES.has(dataset.table));
}

/** Points a dataset at the same mock rows the operational pages show in Force Demo Mode. */
export function withDemoRows(dataset: CatalogDataset, sectorCategory: string, now: Date = new Date()): CatalogDataset {
  return isDemoBackedDataset(dataset) ? { ...dataset, demoRows: { sectorCategory, asOf: formatEstDate(now) } } : dataset;
}
