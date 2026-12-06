import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';

function normalized(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Item names keyed by upper-cased SKU. Inventory names win over the Infor item
 * overview, which wins over duty item descriptions; names equal to the SKU are skipped.
 */
export async function loadItemNamesBySku(companyId: string, skus: string[]): Promise<Map<string, string>> {
  const itemSkus = Array.from(new Set(skus.map(normalized).filter(Boolean)));
  const nameBySku = new Map<string, string>();
  if (!itemSkus.length) return nameBySku;
  const upperSkus = itemSkus.map((sku) => sku.toUpperCase());
  const [inventoryRows, overviewRows, dutyRows] = await Promise.all([
    prisma
      .$queryRaw<Array<{ sku: string; itemName: string }>>(Prisma.sql`
        SELECT DISTINCT ON (UPPER(TRIM("sku"))) "sku", "itemName"
        FROM "InventorySnapshot"
        WHERE "companyId" = ${companyId}
          AND UPPER(TRIM("sku")) = ANY(${upperSkus}::text[])
        ORDER BY UPPER(TRIM("sku")), "snapshotDate" DESC
      `)
      .catch(() => []),
    prisma.inforItemOverviewCache
      .findMany({
        where: { companyId, itemNumber: { in: itemSkus } },
        select: { itemNumber: true, description: true },
      })
      .catch(() => []),
    prisma.companyItemDuty
      .findMany({
        where: { companyId, itemSku: { in: itemSkus } },
        select: { itemSku: true, itemDescription: true },
      })
      .catch(() => []),
  ]);
  const setName = (sku: unknown, description: unknown) => {
    const skuKey = normalized(sku).toUpperCase();
    const name = normalized(description);
    if (skuKey && name && name.toUpperCase() !== skuKey) nameBySku.set(skuKey, name);
  };
  for (const row of dutyRows) setName(row.itemSku, row.itemDescription);
  for (const row of overviewRows) setName(row.itemNumber, row.description);
  for (const row of inventoryRows) setName(row.sku, row.itemName);
  return nameBySku;
}
