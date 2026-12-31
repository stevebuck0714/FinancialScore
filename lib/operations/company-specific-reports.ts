import { SECTOR_CATEGORIES } from '@/data/industrySectors';
import { parseAssignedCompanyReports, parseOperationalHubConfig } from '@/lib/operations/operational-hub-overlay';

const ALL_SECTOR_CATEGORIES = SECTOR_CATEGORIES.map((sector) => String(sector.code));

export type CompanyReportTemplate = {
  key: string;
  label: string;
  tabKey: string;
  group: string;
  sectorCategories: string[];
};

export const ATLANTIC_PRECISION_COMPANY_IDS = new Set([
  // Production Atlantic Precision Resource
  'cmmcp278j0002kz0439rlixdj',
]);

export const HUNT_REAL_ESTATE_COMPANY_IDS = new Set([
  // Production Hunt Real Estate
  'cmrh220lc0000l704xosiu76m',
]);

export const CTR_PAYROLL_SERVICES_COMPANY_IDS = new Set([
  // Production CTR Payroll Services
  'cmtu0xvr20000l204ooks14kn',
]);

export const COGENT_SCIENTIFIC_COMPANY_IDS = new Set([
  // Production Cogent Scientific
  'cmowy17lw0000ig04fz6rq4zv',
]);

export const FIVE_GENERATION_BAKERS_COMPANY_IDS = new Set([
  // Production 5 Generation Bakers
  'cmq6pjenb0001l5049udok08d',
]);

export const BENNS_GRANT_COMPANY_IDS = new Set([
  // Production Benns Grant
  'cmvzrhzis0000kw08conjfsll',
]);

export type CompanyCodeTab = { key: string; label: string };

/** Operational Hub tabs built for Benns Grant; no other company has them. */
export const BENNS_GRANT_TABS: CompanyCodeTab[] = [
  { key: 'property_financials', label: 'Property Financials' },
  { key: 'investor_ledger', label: 'Investor Ledger' },
  { key: 'entity_financials', label: 'Entity Financials' },
  { key: 'construction_assets', label: 'Construction & Fixed Assets' },
];

/** Report labels match the report titles on each page. */
const BENNS_GRANT_REPORTS: Array<{ tabKey: string; group: string; reports: Array<{ key: string; label: string }> }> = [
  {
    tabKey: 'property_financials',
    group: 'Property Financials',
    reports: [
      { key: 'propertyFinancialOverview', label: 'Property Operations' },
      { key: 'propertyIncomeExpenseTrend', label: 'Income and Expenses by Month' },
      { key: 'propertyAccountDetail', label: 'Account Detail' },
      { key: 'propertyOccupancyTrend', label: 'Occupancy Trends' },
      { key: 'propertyCashActivity', label: 'Cash Activity' },
      { key: 'propertyVendorSpend', label: 'Vendor Spend' },
      { key: 'propertyOperatingMetrics', label: 'Apartment Operating Metrics' },
      { key: 'propertyDebtService', label: 'Debt Service' },
      { key: 'propertySourceReconciliation', label: 'BGAH / SLN Source Reconciliation' },
    ],
  },
  {
    tabKey: 'investor_ledger',
    group: 'Investor Ledger',
    reports: [
      { key: 'investorCapitalRollforward', label: 'Member Capital Rollforward' },
      { key: 'investorOwnershipTransfers', label: 'Non-Cash Ownership Transfers' },
      { key: 'investorQuickBooksActivity', label: 'QuickBooks Member Activity' },
      { key: 'investorWaterfallPreview', label: 'Distribution Waterfall' },
      { key: 'investorAnnualCapitalRollforward', label: 'Annual Capital Account Rollforward' },
      { key: 'investorMemberStatements', label: 'Member Statements' },
    ],
  },
  {
    tabKey: 'entity_financials',
    group: 'Entity Financials',
    reports: [
      { key: 'entityDetailedIncomeStatement', label: 'Entity Financial Statements' },
      { key: 'entityBookToTaxReconciliation', label: 'Book-to-Tax Reconciliation' },
      { key: 'entityBooksIntegrityExceptions', label: 'Books Integrity Exceptions' },
    ],
  },
  {
    tabKey: 'construction_assets',
    group: 'Construction & Fixed Assets',
    reports: [
      { key: 'constructionDrawHistory', label: 'Draw History' },
      { key: 'constructionSourcesUses', label: 'Sources & Uses' },
      { key: 'fixedAssetRegister', label: 'Fixed Asset Register' },
      { key: 'fixedAssetDepreciationSchedule', label: 'Depreciation Schedule' },
      { key: 'constructionDebtSchedule', label: 'Loan Schedule' },
    ],
  },
];

export const BENNS_GRANT_REPORT_KEYS = new Set(BENNS_GRANT_REPORTS.flatMap((tab) => tab.reports.map((report) => report.key)));

export const COMPANY_REPORT_CATALOG: CompanyReportTemplate[] = [
  ...BENNS_GRANT_REPORTS.flatMap((tab) =>
    tab.reports.map((report) => ({ ...report, tabKey: tab.tabKey, group: tab.group, sectorCategories: ['53'] }))
  ),
  {
    key: 'customersSalesForecast',
    label: 'Customer Sales Forecast',
    tabKey: 'sales',
    group: 'Sales',
    sectorCategories: ALL_SECTOR_CATEGORIES,
  },
  {
    key: 'salesPipelineSummary',
    label: 'Talent Overview',
    tabKey: 'hubspot_sales',
    group: 'Sales',
    sectorCategories: ['54', '56'],
  },
  {
    key: 'salesDealsByStage',
    label: 'Deals by Stage',
    tabKey: 'hubspot_sales',
    group: 'Sales',
    sectorCategories: ['54', '56'],
  },
  {
    key: 'salesRepLeaderboard',
    label: 'Sales Rep Activity',
    tabKey: 'hubspot_sales',
    group: 'Sales',
    sectorCategories: ['54', '56'],
  },
  {
    key: 'salesActivitySummary',
    label: 'Sales Activity',
    tabKey: 'hubspot_sales',
    group: 'Sales',
    sectorCategories: ['54', '56'],
  },
  {
    key: 'overviewStdExecutionVelocity',
    label: 'Execution Velocity',
    tabKey: 'dashboard',
    group: 'Overview',
    sectorCategories: ALL_SECTOR_CATEGORIES,
  },
  ...[
    { key: 'realEstateExecutiveDashboard', label: 'Executive Dashboard' },
    { key: 'realEstateRegionalReport', label: 'Regional Report' },
    { key: 'realEstateDivisionReport', label: 'Division Report' },
    { key: 'realEstateOfficeReport', label: 'Office Report' },
  ].map((report) => ({ ...report, tabKey: 'dashboard', group: 'Overview', sectorCategories: ['53'] })),
  {
    key: 'arContractCashFlowSummary',
    label: 'Customer Contract and Cash Flow Summary',
    tabKey: 'ar',
    group: 'AR',
    sectorCategories: ALL_SECTOR_CATEGORIES,
  },
  {
    key: 'overviewBureauExecutiveScorecard',
    label: 'Executive Operational Scorecard',
    tabKey: 'dashboard',
    group: 'Overview',
    sectorCategories: ['54'],
  },
  {
    key: 'productsProductMarginAnalysis',
    label: 'Product Margin Analysis',
    tabKey: 'products_skus',
    group: 'Products',
    sectorCategories: ['42'],
  },
  {
    key: 'productsWholesaleRawData',
    label: 'Customer Orders',
    tabKey: 'products_skus',
    group: 'Products',
    sectorCategories: ['42'],
  },
  {
    key: 'productsSgpPriceChanges',
    label: 'Price Changes from SGP',
    tabKey: 'products_skus',
    group: 'Products',
    sectorCategories: ['42'],
  },
  {
    key: 'productsRevenueForecast',
    label: 'Monthly Forecast',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsForecastRollup',
    label: 'Forecast Rollup',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsMonthlyRevenue',
    label: 'Monthly Revenue',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsRevenueRollup',
    label: 'Revenue Rollup',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsGoalUpdate',
    label: 'Goal Update',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsPerformance',
    label: 'Performance',
    tabKey: 'products_skus',
    group: 'Products',
    sectorCategories: ['42'],
  },
  {
    key: 'productsReports',
    label: 'Reports',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'productsYtdGap',
    label: 'YTD Gap Analysis',
    tabKey: 'projections',
    group: 'Projections',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsManagement',
    label: 'Group Management',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsMarginAnalysis',
    label: 'Group Margin Analysis',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsMonthlyForecast',
    label: 'Monthly Forecast',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsForecastRollup',
    label: 'Forecast Rollup',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsMonthlyRevenue',
    label: 'Monthly Revenue',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsRevenueRollup',
    label: 'Revenue Rollup',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'groupsYtdGap',
    label: 'YTD Gap Analysis',
    tabKey: 'groups',
    group: 'Group',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsItemOrderHistory',
    label: 'Order History',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'productsVendorPricing',
    label: 'Vendor Contracts',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsVendorPricing',
    label: 'Vendor Pricing',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsMonthlyForecast',
    label: 'Monthly Forecast',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsForecastRollup',
    label: 'Forecast Rollup',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsDutiesTariffs',
    label: 'Duties & Tariffs',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'vendorsSgpFreight',
    label: 'Freight',
    tabKey: 'vendors',
    group: 'Vendors',
    sectorCategories: ['42'],
  },
  {
    key: 'hiringOpenJobs',
    label: 'Open Jobs',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringApplicantPipeline',
    label: 'Applicant Pipeline',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringFunnelByRole',
    label: 'Funnel by Role',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringTimeToFillByJob',
    label: 'Time to Fill by Hire',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringApplicantsByJob',
    label: 'Applicants by Job',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringPostingPerformance',
    label: 'Posting Performance',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'hiringOnboardingPipeline',
    label: 'Onboarding / New Hires',
    tabKey: 'hiring',
    group: 'Hiring',
    sectorCategories: ['56'],
  },
  {
    key: 'lsWorkforceSummary',
    label: 'Workforce Summary',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsCompensationByRole',
    label: 'Compensation by Role',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsEmployeeCompensationRoster',
    label: 'Employee Compensation Roster',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsHeadcountByRole',
    label: 'Headcount by Role',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsHeadcountByDepartment',
    label: 'Headcount by Department',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsLocationPayTypeMix',
    label: 'Location / Pay Type Mix',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsBillRateLevelCoverage',
    label: 'Bill Rate Level Coverage',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsPtoBalances',
    label: 'PTO / Leave Balances',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsBenefitsParticipation',
    label: 'Benefits Participation',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsLossRate',
    label: 'Employee Loss Rate',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsOneYearRetention',
    label: 'One-Year Retention Rate',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'lsEmployeeEnps',
    label: 'Employee eNPS',
    tabKey: 'labor_scheduling',
    group: 'Labor & Scheduling',
    sectorCategories: ['56'],
  },
  {
    key: 'rbBillRateLevelSummary',
    label: 'Bill Rate Level Summary',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'ueCostByBillRateLevel',
    label: 'PAY TO BILL RATE LEVEL',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'rbEmployeesByBillRateLevel',
    label: 'Employees by Bill Rate Level',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'rbEmployeesByMarketBillRateLevel',
    label: 'Employees by Market + Bill Rate Level',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'rbEstimatedBillableEconomics',
    label: 'Estimated Billable Economics by Employee',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'rbUnavailableRateInputs',
    label: 'Missing Rate Card / Hours Inputs',
    tabKey: 'revenue_billables',
    group: 'Revenue & Billables',
    sectorCategories: ['56'],
  },
  {
    key: 'ueUnitEconomicsInputs',
    label: 'Unit Economics Inputs',
    tabKey: 'unit_economics',
    group: 'Unit Economics',
    sectorCategories: ['56'],
  },
  {
    key: 'ueCostByRole',
    label: 'Total Pay by Role',
    tabKey: 'unit_economics',
    group: 'Unit Economics',
    sectorCategories: ['56'],
  },
  {
    key: 'ueCostByLocation',
    label: 'Pay by Location',
    tabKey: 'unit_economics',
    group: 'Unit Economics',
    sectorCategories: ['56'],
  },
  {
    key: 'ueMissingBillRateLevel',
    label: 'Missing Bill Rate Level / Next Inputs',
    tabKey: 'unit_economics',
    group: 'Unit Economics',
    sectorCategories: ['56'],
  },
  ...[
    { key: 'crewtracksKpis', label: 'Crewtracks KPI Cards' },
    { key: 'crewtracksCrewProductivity', label: 'Crew Productivity' },
    { key: 'crewtracksJobProductivity', label: 'Job Productivity' },
    { key: 'crewtracksExceptions', label: 'Crew Exceptions' },
    { key: 'crewtracksRecentTime', label: 'Recent Crew Time' },
  ].map((report) => ({ ...report, tabKey: 'job_cost_control', group: 'Job Cost Control', sectorCategories: ['23'] })),
  ...[
    { key: 'constructionInventoryKpis', label: 'Inventory KPI Cards' },
    { key: 'hiltiAssetsByCategory', label: 'Equipment & Tools by Category' },
    { key: 'hiltiAssetsByJob', label: 'Equipment & Tools by Job' },
    { key: 'hiltiMaintenanceQueue', label: 'Equipment Maintenance & Compliance Queue' },
    { key: 'hiltiIdleAssets', label: 'Idle / Underutilized Equipment' },
    { key: 'constructionMaterialsByCategory', label: 'Materials by Category' },
    { key: 'constructionMaterialsByJob', label: 'Materials by Job' },
    { key: 'constructionMaterialsReorderQueue', label: 'Materials Reorder Queue' },
    { key: 'constructionMaterialsAging', label: 'Materials Aging' },
    { key: 'hiltiAssetRegister', label: 'Equipment Asset Register' },
  ].map((report) => ({ ...report, tabKey: 'construction_inventory', group: 'Inventory', sectorCategories: ['23'] })),
];

export const HUNT_REAL_ESTATE_REPORT_KEYS = new Set([
  'realEstateExecutiveDashboard',
  'realEstateRegionalReport',
  'realEstateDivisionReport',
  'realEstateOfficeReport',
]);

const ATLANTIC_ONLY_GROUP_REPORT_KEYS = new Set([
  'groupsManagement',
  'groupsMarginAnalysis',
  'groupsMonthlyForecast',
  'groupsForecastRollup',
  'groupsMonthlyRevenue',
  'groupsRevenueRollup',
]);

const ATLANTIC_ONLY_VENDOR_REPORT_KEYS = new Set([
  'vendorsItemOrderHistory',
  'productsVendorPricing',
  'vendorsVendorPricing',
  'vendorsMonthlyForecast',
  'vendorsForecastRollup',
  'vendorsDutiesTariffs',
  'vendorsSgpFreight',
]);

const COGENT_ONLY_SALES_REPORT_KEYS = new Set([
  'salesPipelineSummary',
  'salesDealsByStage',
  'salesRepLeaderboard',
  'salesActivitySummary',
]);

const COGENT_ONLY_HIRING_REPORT_KEYS = new Set([
  'hiringOpenJobs',
  'hiringApplicantPipeline',
  'hiringFunnelByRole',
  'hiringTimeToFillByJob',
  'hiringApplicantsByJob',
  'hiringPostingPerformance',
  'hiringOnboardingPipeline',
]);

const COGENT_ONLY_LABOR_REPORT_KEYS = new Set([
  'lsWorkforceSummary',
  'lsCompensationByRole',
  'lsEmployeeCompensationRoster',
  'lsHeadcountByRole',
  'lsHeadcountByDepartment',
  'lsLocationPayTypeMix',
  'lsBillRateLevelCoverage',
  'lsPtoBalances',
  'lsBenefitsParticipation',
  'lsLossRate',
  'lsOneYearRetention',
  'lsEmployeeEnps',
]);

const COGENT_ONLY_REVENUE_REPORT_KEYS = new Set([
  'rbBillRateLevelSummary',
  'rbEmployeesByBillRateLevel',
  'rbEmployeesByMarketBillRateLevel',
  'rbEstimatedBillableEconomics',
  'rbUnavailableRateInputs',
  'ueCostByBillRateLevel',
]);

const COGENT_ONLY_UNIT_ECONOMICS_REPORT_KEYS = new Set([
  'ueUnitEconomicsInputs',
  'ueCostByRole',
  'ueCostByLocation',
  'ueMissingBillRateLevel',
]);

const COGENT_ONLY_REPORT_KEYS = new Set([
  ...COGENT_ONLY_SALES_REPORT_KEYS,
  ...COGENT_ONLY_HIRING_REPORT_KEYS,
  ...COGENT_ONLY_LABOR_REPORT_KEYS,
  ...COGENT_ONLY_REVENUE_REPORT_KEYS,
  ...COGENT_ONLY_UNIT_ECONOMICS_REPORT_KEYS,
]);

export const ATLANTIC_ONLY_VENDOR_REPORTS = COMPANY_REPORT_CATALOG.filter((report) =>
  ATLANTIC_ONLY_VENDOR_REPORT_KEYS.has(report.key)
);

export const COGENT_ONLY_HIRING_REPORTS = COMPANY_REPORT_CATALOG.filter((report) =>
  COGENT_ONLY_HIRING_REPORT_KEYS.has(report.key)
);

export const COGENT_ONLY_LABOR_REPORTS = COMPANY_REPORT_CATALOG.filter((report) =>
  COGENT_ONLY_LABOR_REPORT_KEYS.has(report.key)
);

export const COGENT_ONLY_REVENUE_REPORTS = COMPANY_REPORT_CATALOG.filter((report) =>
  COGENT_ONLY_REVENUE_REPORT_KEYS.has(report.key)
);

export const COGENT_ONLY_REPORTS = COMPANY_REPORT_CATALOG.filter((report) =>
  COGENT_ONLY_REPORT_KEYS.has(report.key)
);

const COMPANY_REPORT_KEY_SET = new Set(COMPANY_REPORT_CATALOG.map((report) => report.key));

export function isAtlanticPrecisionCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (ATLANTIC_PRECISION_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('atlantic precision');
}

/** Tooling and prototype items Atlantic Precision bills without a T- or P- prefix. */
const ATLANTIC_PRECISION_NON_PRODUCT_ITEMS = new Set([
  'PPAP SAMPLES', // prototype
  'TOOL', // tooling
]);

/** Atlantic Precision does not count tooling (T-) or prototype (P-) items as product revenue. */
export function isNonProductItem(companyId: string | null | undefined, itemSku: unknown): boolean {
  if (!isAtlanticPrecisionCompany(companyId)) return false;
  const sku = String(itemSku ?? '').trim();
  return /^[TP]-/i.test(sku) || ATLANTIC_PRECISION_NON_PRODUCT_ITEMS.has(sku.replace(/\s+/g, ' ').toUpperCase());
}

/** Overseas customers Atlantic Precision leaves out of product revenue. */
const ATLANTIC_PRECISION_EXCLUDED_CUSTOMER_IDS = new Set([
  '1577122', // Modine Thermal Systems (Shanghai)
  '1782401', // Shanghai Zi Yan Alloy Application Technology
  '1577114', // Modine Do Brasil Sistemas Termicos
  '1577121', // Modine Airedale Int'l Air Conditioning
  '1577124', // MDA Hungary Autoipari
  '1152701', // PEKM Kabeltechnik
  '1738507', // Marathon Electric India
]);

export function isExcludedProductCustomer(companyId: string | null | undefined, customerId: unknown): boolean {
  if (!isAtlanticPrecisionCompany(companyId)) return false;
  const id = String(customerId ?? '').trim().replace(/^0+(?=\d)/, '');
  return ATLANTIC_PRECISION_EXCLUDED_CUSTOMER_IDS.has(id);
}

/**
 * Atlantic Precision invoices that move product between a customer's locations
 * rather than sell it. Each pair offsets, and the client reports neither side.
 */
const ATLANTIC_PRECISION_EXCLUDED_INVOICE_NOS = new Set([
  // Jun 2026 Daikin transfer of 42,000 x 4590-51001 from 1319905 to 1319903,
  // processed as an RMA credit plus a re-invoice instead of through OE.
  'CR0000001344',
  '202603161',
]);

export function isExcludedProductInvoice(companyId: string | null | undefined, invoiceNo: unknown): boolean {
  if (!isAtlanticPrecisionCompany(companyId)) return false;
  return ATLANTIC_PRECISION_EXCLUDED_INVOICE_NOS.has(String(invoiceNo ?? '').trim().toUpperCase());
}

/**
 * Header-only adjustment memos (debit memos, price corrections) the client has
 * approved for item actuals. Each one is added only after the client confirms
 * it belongs on the order's item; every other memo stays out.
 */
const ATLANTIC_PRECISION_APPROVED_ADJUSTMENT_MEMOS = new Set([
  'DR0000000240', // Nov 2026 Modine RI 4502-2501 price correction on invoice 202605808
]);

export function isApprovedInvoiceAdjustment(companyId: string | null | undefined, invoiceNo: unknown): boolean {
  if (!isAtlanticPrecisionCompany(companyId)) return false;
  return ATLANTIC_PRECISION_APPROVED_ADJUSTMENT_MEMOS.has(String(invoiceNo ?? '').trim().toUpperCase());
}

export function isHuntRealEstateCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (HUNT_REAL_ESTATE_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('hunt real estate');
}

export function isBennsGrantCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (BENNS_GRANT_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('benns grant') || name === 'bgah demo';
}

/** Tabs a company has because they were built for it, listed under This company in Site Admin. */
export function getCompanyCodeTabs(companyId?: string | null, companyName?: string | null): CompanyCodeTab[] {
  return isBennsGrantCompany(companyId, companyName) ? BENNS_GRANT_TABS : [];
}

export function isCtrPayrollServicesCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (CTR_PAYROLL_SERVICES_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('ctr payroll');
}

export function isCogentScientificCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (COGENT_SCIENTIFIC_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('cogent');
}

export function isFiveGenerationBakersCompany(
  companyId?: string | null,
  companyName?: string | null
): boolean {
  if (FIVE_GENERATION_BAKERS_COMPANY_IDS.has(String(companyId || '').trim())) return true;
  const name = String(companyName || '').trim().toLowerCase();
  return name.includes('5 generation bakers');
}

export function isCompanySpecificReportKey(reportKey: string): boolean {
  return COMPANY_REPORT_KEY_SET.has(String(reportKey || '').trim());
}

export function isCompanySpecificReportForSector(
  reportKey: string,
  sectorCategory?: string | null
): boolean {
  const template = getCompanyReportTemplate(reportKey);
  if (!template) return false;
  const sector = String(sectorCategory || '').trim();
  if (!sector) return false;
  return template.sectorCategories.includes(sector);
}

export function isAtlanticOnlyVendorReportKey(reportKey: string): boolean {
  return ATLANTIC_ONLY_VENDOR_REPORTS.some((report) => report.key === reportKey);
}

export function getCompanyReportTemplate(reportKey: string): CompanyReportTemplate | null {
  const key = String(reportKey || '').trim();
  return COMPANY_REPORT_CATALOG.find((report) => report.key === key) || null;
}

export function getCompanyReportCatalogForSector(sectorCategory?: string | null): CompanyReportTemplate[] {
  const sector = String(sectorCategory || '').trim();
  if (!sector) return [];
  return COMPANY_REPORT_CATALOG.filter((report) => report.sectorCategories.includes(sector));
}

function catalogVisibleForCompany(
  report: CompanyReportTemplate,
  args: { companyId?: string | null; companyName?: string | null }
): boolean {
  // Atlantic's former Performance page has no standalone report definition:
  // it only renders generic product widgets. Do not offer or restore it.
  if (report.key === 'productsPerformance' && isAtlanticPrecisionCompany(args.companyId, args.companyName)) {
    return false;
  }
  if (report.key === 'customersSalesForecast' && isAtlanticPrecisionCompany(args.companyId, args.companyName)) {
    return false;
  }
  if (HUNT_REAL_ESTATE_REPORT_KEYS.has(report.key)) {
    return isHuntRealEstateCompany(args.companyId, args.companyName);
  }
  if (BENNS_GRANT_REPORT_KEYS.has(report.key)) {
    return isBennsGrantCompany(args.companyId, args.companyName);
  }
  if (report.key === 'overviewBureauExecutiveScorecard') {
    return isCtrPayrollServicesCompany(args.companyId, args.companyName);
  }
  if (ATLANTIC_ONLY_VENDOR_REPORT_KEYS.has(report.key) || ATLANTIC_ONLY_GROUP_REPORT_KEYS.has(report.key)) {
    return isAtlanticPrecisionCompany(args.companyId, args.companyName);
  }
  if (COGENT_ONLY_REPORT_KEYS.has(report.key)) {
    return isCogentScientificCompany(args.companyId, args.companyName);
  }
  return true;
}

function grandfatherAssignedReportKeys(args: {
  companyId?: string | null;
  companyName?: string | null;
}): string[] {
  const keys: string[] = [];
  if (isHuntRealEstateCompany(args.companyId, args.companyName)) {
    keys.push(...Array.from(HUNT_REAL_ESTATE_REPORT_KEYS));
  }
  if (isBennsGrantCompany(args.companyId, args.companyName)) {
    keys.push(...Array.from(BENNS_GRANT_REPORT_KEYS));
  }
  if (isCtrPayrollServicesCompany(args.companyId, args.companyName)) {
    keys.push('overviewBureauExecutiveScorecard');
  }
  if (isAtlanticPrecisionCompany(args.companyId, args.companyName)) {
    COMPANY_REPORT_CATALOG.forEach((report) => {
      if (report.sectorCategories.includes('42') && report.key !== 'productsPerformance') keys.push(report.key);
    });
  }
  if (isCogentScientificCompany(args.companyId, args.companyName)) {
    COGENT_ONLY_REPORTS.forEach((report) => keys.push(report.key));
  }
  if (isFiveGenerationBakersCompany(args.companyId, args.companyName)) {
    keys.push('customersSalesForecast');
  }
  return keys;
}

export function resolveAssignedCompanyReportKeys(args: {
  companyId?: string | null;
  companyName?: string | null;
  hubConfig?: unknown;
  sections?: Record<string, any> | null;
}): Set<string> {
  const hub = parseOperationalHubConfig(args.hubConfig);
  const sections =
    args.sections && typeof args.sections === 'object' && !Array.isArray(args.sections)
      ? args.sections
      : hub.sections && typeof hub.sections === 'object' && !Array.isArray(hub.sections)
        ? hub.sections
        : {};
  const assigned = new Set<string>([
    ...parseAssignedCompanyReports(hub),
    ...grandfatherAssignedReportKeys(args),
  ]);
  COMPANY_REPORT_CATALOG.forEach((report) => {
    if (sections[report.key] === true) assigned.add(report.key);
  });
  if (isAtlanticPrecisionCompany(args.companyId, args.companyName)) {
    assigned.delete('productsPerformance');
  }
  assigned.forEach((key) => {
    const template = getCompanyReportTemplate(key);
    if (template && !catalogVisibleForCompany(template, args)) assigned.delete(key);
  });
  return assigned;
}

function catalogTabMatches(reportTabKey: string, moduleKey: string): boolean {
  if (reportTabKey === moduleKey) return true;
  const productTabs = new Set(['products', 'products_skus']);
  if (productTabs.has(reportTabKey) && productTabs.has(moduleKey)) return true;
  return reportTabKey === 'groups' && moduleKey === 'groups';
}

export function getAssignedCompanyCatalogReports(args: {
  companyId?: string | null;
  companyName?: string | null;
  sectorCategory?: string | null;
  hubConfig?: unknown;
  sections?: Record<string, any> | null;
  tabKey?: string | null;
}): CompanyReportTemplate[] {
  const assigned = resolveAssignedCompanyReportKeys(args);
  const tabKey = String(args.tabKey || '').trim();
  return getCompanyReportCatalogForSector(args.sectorCategory).filter((report) => {
    if (!catalogVisibleForCompany(report, args)) return false;
    if (!assigned.has(report.key)) return false;
    if (tabKey && !catalogTabMatches(report.tabKey, tabKey)) return false;
    return true;
  });
}

export function getUnassignedCompanyCatalogReports(args: {
  companyId?: string | null;
  companyName?: string | null;
  sectorCategory?: string | null;
  hubConfig?: unknown;
  sections?: Record<string, any> | null;
  tabKey?: string | null;
}): CompanyReportTemplate[] {
  const assigned = resolveAssignedCompanyReportKeys(args);
  const tabKey = String(args.tabKey || '').trim();
  return getCompanyReportCatalogForSector(args.sectorCategory).filter((report) => {
    if (!catalogVisibleForCompany(report, args)) return false;
    if (assigned.has(report.key)) return false;
    if (tabKey && !catalogTabMatches(report.tabKey, tabKey)) return false;
    return true;
  });
}

export function getUnassignedCompanyCatalogTabs(args: {
  companyId?: string | null;
  companyName?: string | null;
  sectorCategory?: string | null;
  hubConfig?: unknown;
  sections?: Record<string, any> | null;
}): Array<{ tabKey: string; label: string }> {
  const seen = new Map<string, string>();
  getUnassignedCompanyCatalogReports(args).forEach((report) => {
    if (!seen.has(report.tabKey)) seen.set(report.tabKey, report.group);
  });
  return Array.from(seen.entries()).map(([tabKey, label]) => ({ tabKey, label }));
}

export function isAssignedCompanyReportEnabled(args: {
  reportKey: string;
  companyId?: string | null;
  companyName?: string | null;
  hubConfig?: unknown;
  sections?: Record<string, any> | null;
}): boolean {
  const reportKey = String(args.reportKey || '').trim();
  if (!isCompanySpecificReportKey(reportKey)) return false;
  if (!resolveAssignedCompanyReportKeys(args).has(reportKey)) return false;
  const hub = parseOperationalHubConfig(args.hubConfig);
  const sections =
    args.sections && typeof args.sections === 'object' && !Array.isArray(args.sections)
      ? args.sections
      : hub.sections && typeof hub.sections === 'object' && !Array.isArray(hub.sections)
        ? hub.sections
        : {};
  const value = sections[reportKey];
  return value === undefined ? true : value !== false;
}
