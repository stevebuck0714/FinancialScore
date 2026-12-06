import { loadItemNamesBySku } from '@/lib/operations/item-names';
import { loadRevenueDataset } from '@/lib/operations/product-revenue-actual-db';

export type SgpPriceChangeLine = {
  itemSku: string;
  itemName: string;
  customerId: string;
  customerName: string;
  customerPartNumber: string;
  customerGroup: string;
  sgpPrice: number | null;
  contractPrice: number | null;
  priceChange: number | null;
  priceChangePct: number | null;
};

export type SgpPriceChangesDataset = {
  year: number;
  lines: SgpPriceChangeLine[];
};

function normalized(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export async function loadSgpPriceChangesDataset(params: {
  companyId: string;
  year: number;
}): Promise<SgpPriceChangesDataset> {
  const dataset = await loadRevenueDataset({ companyId: params.companyId, year: params.year, includeAllLines: true });

  // Prices are stored per customer group + item, so one row per customer, group, item, and customer P/N.
  const byKey = new Map<string, Omit<SgpPriceChangeLine, 'itemName' | 'priceChange' | 'priceChangePct'>>();
  for (const line of dataset.lines) {
    const itemSku = normalized(line.itemSku);
    if (!itemSku) continue;
    const sgpPrice = line.sgpPrice == null ? null : Number(line.sgpPrice);
    const contractPrice = line.contractPrice == null ? null : Number(line.contractPrice);
    if (sgpPrice == null && contractPrice == null) continue;
    const customerId = normalized(line.customerId);
    const customerName = normalized(line.customerName) || customerId;
    const customerPartNumber = normalized(line.customerPartNumber);
    const customerGroup = normalized(line.customerGroup);
    const key = [customerId, customerName, customerGroup, itemSku, customerPartNumber]
      .map((part) => part.toUpperCase())
      .join('||');
    if (byKey.has(key)) continue;
    byKey.set(key, { itemSku, customerId, customerName, customerPartNumber, customerGroup, sgpPrice, contractPrice });
  }

  const nameBySku = await loadItemNamesBySku(params.companyId, Array.from(byKey.values()).map((line) => line.itemSku));

  const lines = Array.from(byKey.values()).map((line) => {
    const priceChange =
      line.sgpPrice != null && line.contractPrice != null ? line.contractPrice - line.sgpPrice : null;
    return {
      ...line,
      itemName: nameBySku.get(line.itemSku.toUpperCase()) || '',
      priceChange,
      priceChangePct: priceChange != null && line.sgpPrice ? priceChange / line.sgpPrice : null,
    };
  });
  lines.sort(
    (a, b) =>
      a.itemSku.localeCompare(b.itemSku, undefined, { numeric: true, sensitivity: 'base' }) ||
      a.customerName.localeCompare(b.customerName, undefined, { sensitivity: 'base' })
  );
  return { year: dataset.year, lines };
}
