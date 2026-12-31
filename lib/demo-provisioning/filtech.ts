import {
  DEMO_CUSTOMER_MIX,
  dateKey,
  isBusinessDay,
  numeric,
  provisionManufacturingDemoData,
  utcDate,
  type ManufacturingDemoProfile,
} from './manufacturing';

export const FILTECH_COMPANY_ID = 'cmulunpak0003qhucuae8c7tv';
export const FILTECH_TRAILING_ANNUAL_REVENUE = 20_400_000;

const FILTECH_PROFILE: ManufacturingDemoProfile = {
  source: 'FILTECH_DEMO',
  partNumberPrefix: 'FIL',
  trailingAnnualRevenue: FILTECH_TRAILING_ANNUAL_REVENUE,
  products: [
    { sku: 'FILTECH-100', name: 'Precision Filtration Assembly', category: 'Filtration Assemblies', site: 'East Plant', price: 1_250, mix: 0.34, cogsPct: 0.48, vendor: ['FIL-V-01', 'Apex Filter Media'], productionType: 'Make-to-Order' },
    { sku: 'FILTECH-200', name: 'Industrial Filter Cartridge', category: 'Replacement Cartridges', site: 'East Plant', price: 760, mix: 0.27, cogsPct: 0.44, vendor: ['FIL-V-02', 'Northstar Components'], productionType: 'Make-to-Order' },
    { sku: 'FILTECH-300', name: 'High-Flow Process Module', category: 'Process Modules', site: 'Central Plant', price: 2_100, mix: 0.22, cogsPct: 0.52, vendor: ['FIL-V-03', 'Meridian Fabrication'], productionType: 'Make-to-Order' },
    { sku: 'FILTECH-400', name: 'Service and Maintenance Kit', category: 'Service Kits', site: 'Central Plant', price: 420, mix: 0.17, cogsPct: 0.31, vendor: ['FIL-V-04', 'Summit Industrial Supply'], productionType: 'Service' },
  ],
  customers: [
    ['FIL-C-01', 'Atlantic Process Systems', 'Industrial'],
    ['FIL-C-02', 'Northstar Waterworks', 'Municipal'],
    ['FIL-C-03', 'Pioneer Chemical Solutions', 'Industrial'],
    ['FIL-C-04', 'Summit Food Processing', 'Food & Beverage'],
  ],
  teams: ['East', 'Central'],
  csrs: ['Jordan Lee', 'Morgan Reyes'],
};

export type FiltechNormalizedProductRow = {
  source: 'filtech-demo';
  snapshotDate: Date;
  date: Date;
  orderDate: Date;
  itemId: string;
  itemName: string;
  sku: string;
  category: string;
  site: string;
  customerId: string;
  customerName: string;
  customer: string;
  customerGroup: string;
  customerPartNumber: string;
  orderId: string;
  lineId: string;
  quantitySold: number;
  qtyOrdered: number;
  qtyShipped: number;
  qtyInvoiced: number;
  unitPrice: number;
  unitCost: number;
  unitCostOverride: number;
  revenue: number;
  cogs: number;
  grossMargin: number;
  grossMarginPct: number;
  contractValue: number;
  invoicedAmount: number;
  remainingAmount: number;
  sourceTransaction: string;
};

export function isFiltechDemoCompany(companyId: string): boolean {
  return String(companyId || '').trim() === FILTECH_COMPANY_ID;
}

/**
 * The Operations Product UI expects invoice-like rows rather than the monthly
 * ProductRevenueLine workbook shape. Keep this adapter alongside the canonical
 * demo fixtures so a freshly provisioned Filtech company can render the same
 * reports before any ERP snapshot import exists.
 */
export function buildFiltechNormalizedProductRows(params: {
  startDate: Date;
  endDate: Date;
}): FiltechNormalizedProductRow[] {
  const start = utcDate(
    params.startDate.getUTCFullYear(),
    params.startDate.getUTCMonth(),
    params.startDate.getUTCDate()
  );
  const end = utcDate(
    params.endDate.getUTCFullYear(),
    params.endDate.getUTCMonth(),
    params.endDate.getUTCDate()
  );
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];

  const rows: FiltechNormalizedProductRow[] = [];
  for (let date = new Date(start); date <= end; date = new Date(date.getTime() + 86_400_000)) {
    if (!isBusinessDay(date)) continue;
    const seasonality = 1 + Math.sin((date.getUTCMonth() / 12) * Math.PI * 2) * 0.09;
    const weekday = [0, 0.94, 1.01, 1.04, 1.02, 0.99, 0][date.getUTCDay()];
    const dailyRevenue = numeric((FILTECH_TRAILING_ANNUAL_REVENUE / 260) * seasonality * weekday);
    const dayKey = dateKey(date).replace(/-/g, '');

    for (const [customerIndex, [customerId, customerName, customerGroup]] of FILTECH_PROFILE.customers.entries()) {
      for (const [productIndex, product] of FILTECH_PROFILE.products.entries()) {
        const revenue = numeric(dailyRevenue * product.mix * (DEMO_CUSTOMER_MIX[customerIndex] || 0.25) / 0.25);
        const quantitySold = numeric(revenue / product.price);
        const unitCost = numeric(product.price * product.cogsPct);
        const cogs = numeric(quantitySold * unitCost);
        const grossMargin = numeric(revenue - cogs);
        const orderId = `FIL-${dayKey}-${String(customerIndex + 1).padStart(2, '0')}-${String(productIndex + 1).padStart(2, '0')}`;
        rows.push({
          source: 'filtech-demo',
          snapshotDate: new Date(date),
          date: new Date(date),
          orderDate: new Date(date),
          itemId: product.sku,
          itemName: product.name,
          sku: product.sku,
          category: product.category,
          site: product.site,
          customerId,
          customerName,
          customer: customerName,
          customerGroup,
          customerPartNumber: `FIL-${customerIndex + 1}${productIndex + 1}`,
          orderId,
          lineId: '1-0',
          quantitySold,
          qtyOrdered: quantitySold,
          qtyShipped: quantitySold,
          qtyInvoiced: quantitySold,
          unitPrice: product.price,
          unitCost,
          unitCostOverride: unitCost,
          revenue,
          cogs,
          grossMargin,
          grossMarginPct: revenue > 0 ? numeric((grossMargin / revenue) * 100) : 0,
          contractValue: revenue,
          invoicedAmount: revenue,
          remainingAmount: 0,
          sourceTransaction: `FILTECH-DEMO:${orderId}`,
        });
      }
    }
  }
  return rows;
}

export async function provisionFiltechDemoData(params: { companyId?: string; asOf?: Date; months?: number } = {}) {
  return provisionManufacturingDemoData(FILTECH_PROFILE, { ...params, companyId: params.companyId || FILTECH_COMPANY_ID });
}
