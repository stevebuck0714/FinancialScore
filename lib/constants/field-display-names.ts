/**
 * Centralized mapping of database field names to user-friendly display names.
 * 
 * This is the single source of truth for how account names appear in all financial reports.
 * All income statements, balance sheets, and other reports should use this mapping
 * to ensure consistency across the application.
 * 
 * When adding new accounts:
 * 1. Add the field to the database schema (prisma/schema.prisma)
 * 2. Add the field to the API responses (app/api/master-data/route.ts, etc.)
 * 3. Add the field and display name here
 * 4. All reports will automatically use the correct display name
 */

export const FIELD_DISPLAY_NAMES: Record<string, string> = {
  // Revenue
  revenue: 'Total Revenue',
  rev_residential_sales_revenue: 'Residential Sales Revenue',
  rev_commercial_sales_revenue: 'Commercial Sales Revenue',
  rev_insurance_commission_revenue: 'Insurance Commission Revenue',
  rev_mortgage_origination_revenue: 'Mortgage Origination Revenue',
  rev_title_services_revenue: 'Title Services Revenue',
  
  // COGS
  cogs_residential_sales_commissions: 'Residential Sales Commissions',
  cogs_commercial_sales_commissions: 'Commercial Sales Commissions',
  cogs_mortgage_processing_costs: 'Mortgage Processing Costs',
  cogs_title_search_and_closing_costs: 'Title Search & Closing Costs',
  cogs_insurance_carrier_costs: 'Insurance Carrier Costs',
  cogs_property_operations: 'Property Operations',
  cogsPayroll: 'Payroll',
  cogsOwnerPay: 'Owner Pay',
  cogsContractors: 'Contractors',
  cogsMaterials: 'Materials',
  cogsCommissions: 'Commissions',
  cogsOther: 'Other',
  cogsTotal: 'Total COGS',
  cogs_duties: 'Duties',
  cogs_tariffs: 'Tariffs',
  
  // Calculated fields
  grossProfit: 'GROSS PROFIT',
  
  // Operating Expenses
  payroll: 'Payroll',
  ownerBasePay: 'Owner Base Pay',
  ownersRetirement: "Owner's Retirement",
  benefits: 'Benefits',
  insurance: 'Insurance',
  professionalFees: 'Professional Fees',
  subcontractors: 'Subcontractors',
  rent: 'Rent',
  taxLicense: 'Tax & License',
  phoneComm: 'Phone & Communication',
  infrastructure: 'Infrastructure/Utilities',
  autoTravel: 'Auto & Travel',
  salesExpense: 'Sales & Marketing',
  marketing: 'Marketing',
  trainingCert: 'Training & Certification',
  mealsEntertainment: 'Meals & Entertainment',
  interestExpense: 'Interest Expense',
  depreciationAmortization: 'Depreciation & Amortization',
  otherExpense: 'Other Expense',
  nonOperatingExpense: 'Non-Operating Expense',
  
  // Income Taxes (non-operating)
  stateIncomeTaxes: 'State Income Taxes',
  federalIncomeTaxes: 'Federal Income Taxes',
  nonOperatingIncome: 'Non-Operating Income',
  
  // Calculated totals
  totalOperatingExpenses: 'Total Operating Expenses',
  incomeBeforeTax: 'INCOME BEFORE TAX',
  netIncome: 'NET INCOME',
  
  // Balance Sheet - Assets
  cash: 'Cash',
  escrowAccounts: 'Total Escrow Accounts',
  cashAndCashEquivalents: 'Cash and Cash Equivalents',
  ar: 'Accounts Receivable',
  retainageReceivables: 'Retainage Receivables',
  contractAssets: 'Contract Assets',
  inventory: 'Inventory',
  otherCA: 'Other Current Assets',
  tca: 'Total Current Assets',
  fixedAssets: 'Fixed Assets',
  constructionEquipment: 'Construction Equipment',
  officeEquipment: 'Office Equipment',
  shopEquipment: 'Shop Equipment',
  investments: 'Investments',
  rightOfUseLeases: 'Right of Use - Leases',
  otherAssets: 'Other Assets',
  totalAssets: 'TOTAL ASSETS',
  
  // Balance Sheet - Liabilities
  ap: 'Accounts Payable',
  loc: 'Line of Credit',
  contractLiabilities: 'Contract Liabilities',
  otherCL: 'Other Current Liabilities',
  tcl: 'Total Current Liabilities',
  ltd: 'Long-term Debt',
  totalLiab: 'TOTAL LIABILITIES',
  
  // Balance Sheet - Equity
  ownersCapital: "Owner's Capital",
  ownersDraw: "Owner's Draw",
  commonStock: 'Common Stock',
  preferredStock: 'Preferred Stock',
  retainedEarnings: 'Retained Earnings',
  currentYearNetIncome: 'Current Year Net Income',
  additionalPaidInCapital: 'Additional Paid-In Capital',
  treasuryStock: 'Treasury Stock',
  totalEquity: 'TOTAL EQUITY',
  totalLiabilitiesAndEquity: 'TOTAL LIABILITIES & EQUITY',
  
  // Section Headers
  costOfGoodsSold: 'COST OF GOODS SOLD',
  operatingExpenses: 'OPERATING EXPENSES',
  currentAssets: 'CURRENT ASSETS',
  currentLiabilities: 'CURRENT LIABILITIES',
  equity: 'EQUITY',
};

/**
 * Get the display name for a field.
 * Returns the field name itself if no mapping exists (for backwards compatibility).
 */
export function getFieldDisplayName(fieldName: string): string {
  const mapped = FIELD_DISPLAY_NAMES[fieldName];
  if (mapped) return mapped;

  if (fieldName.startsWith('rev_')) {
    return fieldName
      .replace(/^rev_/, '')
      .split('_')
      .map(part => (part ? part[0].toUpperCase() + part.slice(1) : part))
      .join(' ');
  }

  if (fieldName.startsWith('cogs_')) {
    const label = fieldName
      .replace(/^cogs_/, '')
      .split('_')
      .map(part => (part ? part[0].toUpperCase() + part.slice(1) : part))
      .join(' ');
    return label;
  }

  return fieldName;
}

