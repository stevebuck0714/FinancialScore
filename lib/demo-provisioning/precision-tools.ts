import { provisionManufacturingDemoData, type ManufacturingDemoProfile } from './manufacturing';

export const PRECISION_TOOLS_COMPANY_ID = 'cmybpw4y40001l708phjuv6bc';

const PRECISION_TOOLS_PROFILE: ManufacturingDemoProfile = {
  source: 'PRECISION_TOOLS_DEMO',
  partNumberPrefix: 'PTI',
  trailingAnnualRevenue: 9_600_000,
  products: [
    { sku: 'PTI-100', name: 'Forged Combination Wrench Set', category: 'Wrenches & Sockets', site: 'Main Plant', price: 85, mix: 0.32, cogsPct: 0.46, vendor: ['PTI-V-01', 'Keystone Alloy Steel'], productionType: 'Make-to-Stock' },
    { sku: 'PTI-200', name: 'Precision Screwdriver Kit', category: 'Screwdrivers & Drivers', site: 'Main Plant', price: 42, mix: 0.24, cogsPct: 0.41, vendor: ['PTI-V-02', 'Great Lakes Polymer'], productionType: 'Make-to-Stock' },
    { sku: 'PTI-300', name: 'Industrial Utility Knife & Blades', category: 'Cutlery & Blades', site: 'Blade Shop', price: 28, mix: 0.22, cogsPct: 0.38, vendor: ['PTI-V-03', 'Allegheny Blade Stock'], productionType: 'Make-to-Stock' },
    { sku: 'PTI-400', name: 'Heavy-Duty Pliers Assortment', category: 'Pliers & Cutters', site: 'Main Plant', price: 64, mix: 0.22, cogsPct: 0.44, vendor: ['PTI-V-04', 'Midwest Forging Supply'], productionType: 'Make-to-Stock' },
  ],
  customers: [
    ['PTI-C-01', 'Northline Industrial Supply', 'Industrial Distribution'],
    ['PTI-C-02', 'Harbor Hardware Co-op', 'Retail Hardware'],
    ['PTI-C-03', 'Summit Automotive Parts', 'Automotive Aftermarket'],
    ['PTI-C-04', 'Ridgeway Contractor Supply', 'Construction Supply'],
  ],
  teams: ['Distribution', 'Retail'],
  csrs: ['Dana Whitfield', 'Marcus Ortega'],
};

export async function provisionPrecisionToolsDemoData(params: { companyId?: string; asOf?: Date; months?: number } = {}) {
  return provisionManufacturingDemoData(PRECISION_TOOLS_PROFILE, { ...params, companyId: params.companyId || PRECISION_TOOLS_COMPANY_ID });
}
