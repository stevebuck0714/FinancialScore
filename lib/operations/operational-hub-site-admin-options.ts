import { mapModuleToDataType } from '@/lib/operations/module-registry';
import {
  getOperationalHubDefaultReportsForModule,
  isIsolvedHubReportModule,
  withIsolvedHubReportName,
  withoutIsolvedHubReportName,
  RETAIL_ONLY_PRODUCT_REPORT_KEYS,
  hasExplicitSectorModuleReports,
  isReportDefaultOff,
  isReportExcludedForSector,
} from '@/lib/operations/operational-hub-layout';
import { getAssignedCompanyCatalogReports, isCompanySpecificReportForSector } from '@/lib/operations/company-specific-reports';
import {
  parseOperationalHubCustomReports,
  type HubTabSource,
  type OperationalHubCustomReport,
} from '@/lib/operations/operational-hub-overlay';
import {
  getOperationalHubTabCategories,
  isOperationalHubTabDefaultEnabled as isTabDefaultEnabledForCompany,
} from '@/lib/operations/operational-dashboard-access';
import { GENERIC_OVERVIEW_WIDGET_REPORT_KEYS, sectorHidesGenericOverviewWidgets } from '@/lib/operations/overview-print-options';

const OPERATIONAL_HUB_SECTION_OPTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'productsProductMarginAnalysis', label: 'Product Margin Analysis', group: 'Products' },
  { key: 'productsWholesaleRawData', label: 'Customer Orders', group: 'Products' },
  { key: 'productsSgpPriceChanges', label: 'Price Changes from SGP', group: 'Products' },
  { key: 'productsRevenueForecast', label: 'Volume Forecast', group: 'Projections' },
  { key: 'productsForecastRollup', label: 'Volume Forecast Rollup', group: 'Projections' },
  { key: 'productsMonthlyRevenue', label: 'Monthly Revenue', group: 'Projections' },
  { key: 'productsRevenueRollup', label: 'Revenue Rollup', group: 'Projections' },
  { key: 'productsGoalUpdate', label: 'Goal Update', group: 'Projections' },
  { key: 'productsPerformance', label: 'Performance', group: 'Products' },
  { key: 'productsReports', label: 'Reports', group: 'Projections' },
  { key: 'productsYtdGap', label: 'YTD Gap Analysis', group: 'Projections' },
  { key: 'groupsManagement', label: 'Group Management', group: 'Group' },
  { key: 'groupsMarginAnalysis', label: 'Group Margin Analysis', group: 'Group' },
  { key: 'groupsMonthlyForecast', label: 'Monthly Forecast', group: 'Group' },
  { key: 'groupsForecastRollup', label: 'Forecast Rollup', group: 'Group' },
  { key: 'groupsMonthlyRevenue', label: 'Monthly Revenue', group: 'Group' },
  { key: 'groupsRevenueRollup', label: 'Revenue Rollup', group: 'Group' },
  { key: 'groupsYtdGap', label: 'YTD Gap Analysis', group: 'Group' },
  { key: 'productsRetailForecasting', label: 'Retail Forecasting / Monthly Inventory Report', group: 'Products' },
  { key: 'productsMerchandiseProfitability', label: 'Merchandise Profitability', group: 'Products' },
  { key: 'productsPriceCostComparison', label: 'Weekly Price-Cost Comparison', group: 'Products' },
  { key: 'productsPareto', label: 'Top Products Pareto', group: 'Products' },
  { key: 'productsScatter', label: 'Profitability Scatter', group: 'Products' },
  { key: 'productsScopeSelector', label: 'Scope Selector', group: 'Products' },
  { key: 'productsPriceCostTrend', label: 'Price-Cost Trend', group: 'Products' },
  { key: 'productsPriceCostWaterfall', label: 'Price-Cost Waterfall', group: 'Products' },
  { key: 'productsLossPrevention', label: 'Loss Prevention', group: 'Products' },
  { key: 'productsBottomLossMakers', label: 'Bottom Products (Loss Makers)', group: 'Products' },
  { key: 'productsFreightOtherTracker', label: 'Freight/Other Tracker', group: 'Products' },
  { key: 'productsVendorPricing', label: 'Vendor Contracts', group: 'Vendors' },
  { key: 'vendorsVendorPricing', label: 'Vendor Pricing', group: 'Vendors' },
  { key: 'vendorsDutiesTariffs', label: 'Duties & Tariffs', group: 'Vendors' },
  { key: 'vendorsSgpFreight', label: 'Freight', group: 'Vendors' },
  { key: 'vendorsMonthlyForecast', label: 'Monthly Forecast', group: 'Vendors' },
  { key: 'vendorsForecastRollup', label: 'Forecast Rollup', group: 'Vendors' },
  { key: 'inventoryValueTrend', label: 'Value Trend', group: 'Inventory' },
  { key: 'inventoryMovement', label: 'Inventory Movement', group: 'Inventory' },
  { key: 'inventoryRetailTurns', label: 'Retail Turns / Sell-Through', group: 'Inventory' },
  { key: 'customersWipByCustomer', label: 'WIP / Open Production', group: 'Inventory' },
  { key: 'inventoryCurrentTable', label: 'Current Inventory Table', group: 'Inventory' },
  { key: 'inventoryDistribution', label: 'Value Distribution', group: 'Inventory' },
  { key: 'inventoryAgingObsolescenceV1', label: 'Inventory Aging & Obsolescence', group: 'Inventory' },
  { key: 'inventoryRetailProductAging', label: 'Retail Product Aging', group: 'Inventory' },
  { key: 'cashConversionAnalysis', label: 'Cash Conversion Analysis', group: 'Cash' },
  { key: 'cashBankAccounts', label: 'Bank Accounts Table', group: 'Cash' },
  { key: 'cashDistributionByAccount', label: 'Distribution by Account', group: 'Cash' },
  { key: 'cashFlowMap', label: 'Cash Flow Map', group: 'Cash' },
  { key: 'loansInstrumentTable', label: 'Loan Instruments Table', group: 'Loans' },
  { key: 'loansTermsEditor', label: 'Loan Terms Editor', group: 'Loans' },
  { key: 'loansSchedules', label: 'Loan Schedules Tab', group: 'Loans' },
  { key: 'loansRecentGlActivity', label: 'Actual Transactions (Loan Schedules)', group: 'Loans' },
  { key: 'loansCovenants', label: 'Covenants Tab', group: 'Loans' },
  { key: 'loansLiquidity', label: 'Liquidity Tab', group: 'Loans' },
  { key: 'capTableCurrentOwnership', label: 'Current Ownership Report', group: 'Cap Table' },
  { key: 'capTableFinancingHistory', label: 'Financing Round History', group: 'Cap Table' },
  { key: 'capTableOwnershipEvolution', label: 'Ownership Evolution', group: 'Cap Table' },
  { key: 'capTableDilutionAnalysis', label: 'Dilution Analysis', group: 'Cap Table' },
  { key: 'capTableSecurityClasses', label: 'Security Classes Report', group: 'Cap Table' },
  { key: 'capTableExitWaterfall', label: 'Exit Waterfall Analysis', group: 'Cap Table' },
  { key: 'capTableInvestmentPerformance', label: 'Investment Performance', group: 'Cap Table' },
  { key: 'dailySummaryCards', label: 'Summary KPI Cards', group: 'Daily Financials' },
  { key: 'dailyTrendChart', label: 'Daily Trend Chart', group: 'Daily Financials' },
  { key: 'dailyIncomeStatement', label: 'Income Statement View', group: 'Daily Financials' },
  { key: 'dailyBalanceSheet', label: 'Balance Sheet View', group: 'Daily Financials' },
  { key: 'dailyCashflowStatement', label: 'Cash Flow View', group: 'Daily Financials' },
  { key: 'arSummaryCards', label: 'AR Summary KPI Cards', group: 'AR' },
  { key: 'arBooksBalanceTrend', label: 'AR Balance Trend (Books)', group: 'AR' },
  { key: 'arAgingTrend', label: 'Open AR Aging Trend', group: 'AR' },
  { key: 'arUnpaidByCustomer', label: 'Unpaid Invoices Amount by Customer', group: 'AR' },
  { key: 'arContractCashFlowSummary', label: 'Customer Contract and Cash Flow Summary', group: 'AR' },
  { key: 'arUnpaidInvoices', label: 'Unpaid Invoices', group: 'AR' },
  { key: 'arAgingByCustomerTable', label: 'AR Aging by Customer', group: 'AR' },
  { key: 'arPaidInvoicesByCustomer', label: 'Paid Invoices by Customer', group: 'AR' },
  { key: 'arPaidInvoicesLast12Months', label: 'Last 12 Month Paid Invoices Amount', group: 'AR' },
  { key: 'arCustomerInvoices', label: 'Customer Invoices', group: 'AR' },
  { key: 'arCollectionsTrend', label: 'Collections Trend / DSO Proxy', group: 'AR' },
  { key: 'arCollectionsRiskQueue', label: 'Collections Risk Queue', group: 'AR' },
  { key: 'arAgingByClient', label: 'AR Aging by Client', group: 'AR' },
  { key: 'arDsoTrend', label: 'DSO Trend', group: 'AR' },
  { key: 'arCollectionsByClient', label: 'Collections by Client', group: 'AR' },
  { key: 'arInvoiceToCashCycle', label: 'Invoice-to-Cash Cycle', group: 'AR' },
  { key: 'arTopPastDueClients', label: 'Top Past Due Clients', group: 'AR' },
  { key: 'apSummaryCards', label: 'AP Summary KPI Cards', group: 'AP' },
  { key: 'apBooksBalanceTrend', label: 'AP Balance Trend (Books)', group: 'AP' },
  { key: 'apAgingTrend', label: 'AP Aging Trend', group: 'AP' },
  { key: 'apUnpaidByVendor', label: 'Unpaid Bills Amount by Vendor', group: 'AP' },
  { key: 'apBillSummary', label: 'Bill Summary Table', group: 'AP' },
  { key: 'apUnpaidBills', label: 'Unpaid Bills', group: 'AP' },
  { key: 'apPaidByVendor', label: 'Paid Bills by Vendor', group: 'AP' },
  { key: 'apPaidLast12Months', label: 'Last 12 Month Bills Paid', group: 'AP' },
  { key: 'apPaymentCadenceTrend', label: 'Payment Cadence / DPO Proxy', group: 'AP' },
  { key: 'apPastDueRiskQueue', label: 'Past-Due Risk Queue', group: 'AP' },
  { key: 'apUpcomingDueCalendar', label: 'Upcoming Due Calendar', group: 'AP' },
  { key: 'apAging', label: 'AP Aging', group: 'AP' },
  { key: 'apVendorSpend', label: 'Vendor Spend (insurance, benefits, job boards)', group: 'AP' },
  { key: 'apAccruedPayrollLiabilities', label: 'Accrued Payroll Liabilities', group: 'AP' },
  { key: 'apExpenseRunRate', label: 'Expense Run Rate', group: 'AP' },
  { key: 'cash13WeekTrend', label: '13-Week Trend', group: 'Cash' },
  { key: 'cashBridge', label: 'Bridge (Receipts vs Disbursements)', group: 'Cash' },
  { key: 'customersTop10MonthlyTrend', label: 'Top 10 Customers Monthly Trend', group: 'Customers' },
  { key: 'customersHistoricalSalesGrowth', label: 'Customer Sales History & Growth', group: 'Customers' },
  { key: 'customersTopByRevenue', label: 'Top Customers by Revenue', group: 'Customers' },
  { key: 'customersRevenueDistribution', label: 'Revenue Distribution by Customer', group: 'Customers' },
  { key: 'customersPlatoSalesMetricCards', label: 'Sales Metric Cards', group: 'Customers' },
  { key: 'customersPlatoSalesHistoryChart', label: 'Top 15 Items by Month', group: 'Customers' },
  { key: 'customersPlatoSalesHistoryTables', label: 'Customer Sales and Invoice Volume History', group: 'Customers' },
  { key: 'customersGrossMarginHistoryTable', label: 'Gross Margin by Month', group: 'Customers' },
  { key: 'customersConcentrationRisk', label: 'Concentration Risk', group: 'Customers' },
  { key: 'customersRetentionProxy', label: 'Revenue Retention Proxy', group: 'Customers' },
  { key: 'customersInvoiceVelocity', label: 'Revenue vs Invoice Velocity', group: 'Customers' },
  { key: 'customersAtRiskQueue', label: 'At-Risk Accounts Queue', group: 'Customers' },
  { key: 'lsUtilizationPct', label: 'Utilization % (billable vs paid hours)', group: 'Labor & Scheduling' },
  { key: 'lsFillRate', label: 'Fill Rate (positions filled)', group: 'Labor & Scheduling' },
  { key: 'lsTimeToFill', label: 'Time-to-Fill', group: 'Labor & Scheduling' },
  { key: 'lsAssignmentDuration', label: 'Assignment Duration', group: 'Labor & Scheduling' },
  { key: 'lsIdleWorkforceCost', label: 'Idle Workforce Cost', group: 'Labor & Scheduling' },
  { key: 'lsOvertimeAnalysis', label: 'Overtime Analysis', group: 'Labor & Scheduling' },
  { key: 'lsWorkforceSummary', label: 'Workforce Summary', group: 'Labor & Scheduling' },
  { key: 'lsCompensationByRole', label: 'Compensation by Role', group: 'Labor & Scheduling' },
  { key: 'lsEmployeeCompensationRoster', label: 'Employee Compensation Roster', group: 'Labor & Scheduling' },
  { key: 'lsHeadcountByRole', label: 'Headcount by Role', group: 'Labor & Scheduling' },
  { key: 'lsHeadcountByDepartment', label: 'Headcount by Department', group: 'Labor & Scheduling' },
  { key: 'lsLocationPayTypeMix', label: 'Location / Pay Type Mix', group: 'Labor & Scheduling' },
  { key: 'lsBillRateLevelCoverage', label: 'Bill Rate Level Coverage', group: 'Labor & Scheduling' },
  { key: 'lsPtoBalances', label: 'PTO / Leave Balances', group: 'Labor & Scheduling' },
  { key: 'lsBenefitsParticipation', label: 'Benefits Participation', group: 'Labor & Scheduling' },
  { key: 'lsLossRate', label: 'Employee Loss Rate', group: 'Labor & Scheduling' },
  { key: 'lsOneYearRetention', label: 'One-Year Retention Rate', group: 'Labor & Scheduling' },
  { key: 'lsEmployeeEnps', label: 'Employee eNPS', group: 'Labor & Scheduling' },
  { key: 'hiringOpenJobs', label: 'Open Jobs', group: 'Hiring' },
  { key: 'hiringApplicantPipeline', label: 'Applicant Pipeline', group: 'Hiring' },
  { key: 'hiringFunnelByRole', label: 'Funnel by Role', group: 'Hiring' },
  { key: 'hiringTimeToFillByJob', label: 'Time to Fill by Hire', group: 'Hiring' },
  { key: 'hiringApplicantsByJob', label: 'Applicants by Job', group: 'Hiring' },
  { key: 'hiringPostingPerformance', label: 'Posting Performance', group: 'Hiring' },
  { key: 'hiringOnboardingPipeline', label: 'Onboarding / New Hires', group: 'Hiring' },
  { key: 'payrollClientCensus', label: 'Client / Company Census', group: 'Payroll' },
  { key: 'payrollRunScorecard', label: 'Payroll Run Scorecard', group: 'Payroll' },
  { key: 'payrollGrossToNet', label: 'Gross-to-Net Summary', group: 'Payroll' },
  { key: 'payrollEarningsByCode', label: 'Earnings by Code', group: 'Payroll' },
  { key: 'payrollDeductionsByCode', label: 'Deductions by Code', group: 'Payroll' },
  { key: 'payrollTaxWithholdings', label: 'Tax Withholdings', group: 'Payroll' },
  { key: 'payrollDirectDepositMix', label: 'Direct Deposit Mix', group: 'Payroll' },
  { key: 'payrollPayGroupCalendar', label: 'Pay Groups / Calendar', group: 'Payroll' },
  { key: 'payrollGlExportJournal', label: 'GL Export / Payroll Journal', group: 'Payroll' },
  { key: 'payrollOnTimeProcessing', label: 'On-Time Processing', group: 'Payroll' },
  { key: 'payrollBenefitsEnrollments', label: 'Benefits Enrollments', group: 'Payroll' },
  { key: 'bureauTodayKpis', label: "Today's Operations", group: "Today's Operations" },
  { key: 'bureauNeedsAttention', label: 'Needs Attention Today', group: "Today's Operations" },
  { key: 'bureauTodayRuns', label: 'Payrolls Due Today', group: "Today's Operations" },
  { key: 'bureauProcessorWorkloadToday', label: 'Processor Workload Today', group: "Today's Operations" },
  { key: 'bureauPerfScorecard', label: 'Payroll Performance Scorecard', group: 'Payroll Performance' },
  { key: 'bureauPerfDelaySources', label: 'Delay Sources', group: 'Payroll Performance' },
  { key: 'bureauClientQualityRanking', label: 'Client Service-Quality Ranking', group: 'Payroll Performance' },
  { key: 'bureauProcessorCapacity', label: 'Processor Capacity', group: 'Processor Capacity' },
  { key: 'bureauWorkloadForecast', label: 'Next Two Weeks Workload Forecast', group: 'Processor Capacity' },
  { key: 'bureauProcessorNextWeek', label: 'Processor Load — Next Two Weeks', group: 'Processor Capacity' },
  { key: 'bureauCostToServe', label: 'Cost to Serve', group: 'Client Economics' },
  { key: 'bureauCostToServeStack', label: 'Cost-to-Serve Stack', group: 'Client Economics' },
  { key: 'bureauImplementationCost', label: 'Implementation Cost vs Fee', group: 'Client Economics' },
  { key: 'bureauBillingsByCustomer', label: 'Billings by Customer', group: 'Client Economics' },
  { key: 'bureauBillingsByType', label: 'Billings by Customer Type', group: 'Client Economics' },
  { key: 'bureauBillingsBySize', label: 'Billings by Customer Size', group: 'Client Economics' },
  { key: 'bureauProfitByCustomer', label: 'Profitability by Customer', group: 'Client Economics' },
  { key: 'bureauClientHealth', label: 'Client Health', group: 'Client Economics' },
  { key: 'bureauAccountManagers', label: 'Account Managers', group: 'Client Economics' },
  { key: 'csRevenueByClient', label: 'Revenue by Client', group: 'Customers / Sites' },
  { key: 'csClientProfitability', label: 'Client Profitability', group: 'Customers / Sites' },
  { key: 'csRevenueConcentration', label: 'Revenue Concentration (Top 5 / Top 10)', group: 'Customers / Sites' },
  { key: 'csContractRateCards', label: 'Contract Rate Cards', group: 'Customers / Sites' },
  { key: 'csClientRetentionChurn', label: 'Client Retention / Churn', group: 'Customers / Sites' },
  { key: 'csLowMarginClients', label: 'Low-Margin Clients', group: 'Customers / Sites' },
  { key: 'csClientLifetimeValue', label: 'Client Lifetime Value (proxy)', group: 'Customers / Sites' },
  { key: 'rbBillableHoursByClient', label: 'Billable Hours by Client', group: 'Revenue & Billables' },
  { key: 'rbRevenueFormula', label: 'Revenue = Hours × Bill Rate', group: 'Revenue & Billables' },
  { key: 'rbRevenueByJobType', label: 'Revenue by Job Type', group: 'Revenue & Billables' },
  { key: 'rbAverageBillRateByRole', label: 'Average Bill Rate by Role', group: 'Revenue & Billables' },
  { key: 'rbRevenuePerEmployee', label: 'Revenue per Employee', group: 'Revenue & Billables' },
  { key: 'rbBillRateLevelSummary', label: 'Bill Rate Level Summary', group: 'Revenue & Billables' },
  { key: 'ueCostByBillRateLevel', label: 'PAY TO BILL RATE LEVEL', group: 'Revenue & Billables' },
  { key: 'rbEmployeesByBillRateLevel', label: 'Employees by Bill Rate Level', group: 'Revenue & Billables' },
  { key: 'rbEmployeesByMarketBillRateLevel', label: 'Employees by Market + Bill Rate Level', group: 'Revenue & Billables' },
  { key: 'rbEstimatedBillableEconomics', label: 'Estimated Billable Economics by Employee', group: 'Revenue & Billables' },
  { key: 'rbUnavailableRateInputs', label: 'Missing Rate Card / Hours Inputs', group: 'Revenue & Billables' },
  { key: 'ueSpreadPerHour', label: 'Spread per Hour', group: 'Unit Economics' },
  { key: 'ueGrossMarginByClient', label: 'Gross Margin % by Client', group: 'Unit Economics' },
  { key: 'uePayVsBillRate', label: 'Pay Rate vs Bill Rate Analysis', group: 'Unit Economics' },
  { key: 'ueBurdenCostPerHour', label: 'Burden Cost per Hour', group: 'Unit Economics' },
  { key: 'ueContributionMarginByAssignment', label: 'Contribution Margin by Assignment', group: 'Unit Economics' },
  { key: 'ueMarginCompressionAlerts', label: 'Margin Compression Alerts', group: 'Unit Economics' },
  { key: 'ueUnitEconomicsInputs', label: 'Unit Economics Inputs', group: 'Unit Economics' },
  { key: 'ueCostByRole', label: 'Total Pay by Role', group: 'Unit Economics' },
  { key: 'ueCostByLocation', label: 'Pay by Location', group: 'Unit Economics' },
  { key: 'ueMissingBillRateLevel', label: 'Missing Bill Rate Level / Next Inputs', group: 'Unit Economics' },
  // ── Construction sector ('23') tab sub-sections ──────────────────────────
  // Project Portfolio
  { key: 'ppPortfolioSummary', label: 'Portfolio Summary', group: 'Project Portfolio' },
  { key: 'ppMonthlyMetrics', label: 'MTD + Job Counts', group: 'Project Portfolio' },
  { key: 'ppRevenueVsCostChart', label: 'Revenue vs Cost (12 mo)', group: 'Project Portfolio' },
  { key: 'ppOverheadTrendChart', label: 'Overhead Trend (12 mo)', group: 'Project Portfolio' },
  { key: 'ppScheduleSlippage', label: 'Schedule Slippage Impact', group: 'Project Portfolio' },
  { key: 'ppJobProfitability', label: 'Job Profitability Table', group: 'Project Portfolio' },
  { key: 'ppRiskFlags', label: 'Risk Flags', group: 'Project Portfolio' },
  { key: 'ppTopBottomJobs', label: 'Top / Bottom Jobs', group: 'Project Portfolio' },
  // Job Cost Control
  { key: 'jccJobPicker', label: 'Job Picker', group: 'Job Cost Control' },
  { key: 'jccProfitabilitySnapshot', label: 'Profitability Snapshot', group: 'Job Cost Control' },
  { key: 'jccDailyCost', label: 'Daily Cost vs Budget', group: 'Job Cost Control' },
  { key: 'jccCostCodeVariance', label: 'Cost Code Variance', group: 'Job Cost Control' },
  { key: 'jccCostByType', label: 'Cost by Type', group: 'Job Cost Control' },
  { key: 'jccLaborDetail', label: 'Labor + Equipment Detail', group: 'Job Cost Control' },
  { key: 'jccJobSpecificAr', label: 'Job-Specific AR (drill)', group: 'Job Cost Control' },
  { key: 'jccJobSpecificAp', label: 'Job-Specific AP (drill)', group: 'Job Cost Control' },
  // Commitments & Forecast
  { key: 'cfWipReport', label: 'WIP Report', group: 'Commitments & Forecast' },
  { key: 'cfEacSummary', label: 'EAC Summary', group: 'Commitments & Forecast' },
  { key: 'cfCommitmentExposure', label: 'Commitment Exposure', group: 'Commitments & Forecast' },
  { key: 'cfChangeOrderImpact', label: 'Change Order Impact', group: 'Commitments & Forecast' },
  { key: 'cfOpenCommitments', label: 'Open Commitments', group: 'Commitments & Forecast' },
  // Billing & Cash
  { key: 'bcSummary', label: 'Summary', group: 'Billing & Cash' },
  { key: 'bcArByJob', label: 'AR by Job', group: 'Billing & Cash' },
  { key: 'bcApByJob', label: 'AP by Job', group: 'Billing & Cash' },
  { key: 'bcPriorityList', label: 'Priority List', group: 'Billing & Cash' },
  // Construction AR (project-aware)
  { key: 'caArSummary', label: 'Aging Summary', group: 'Construction AR' },
  { key: 'caArMainTable', label: 'Main Table (toggle)', group: 'Construction AR' },
  { key: 'caArCollectionsPriority', label: 'Collections Priority', group: 'Construction AR' },
  // Construction AP (project-aware)
  { key: 'caApSummary', label: 'Aging Summary', group: 'Construction AP' },
  { key: 'caApMainTable', label: 'Main Table (toggle)', group: 'Construction AP' },
  { key: 'caApPaymentPriority', label: 'Payment Priority', group: 'Construction AP' },
];

const WHOLESALE_ORDERS_SALES_EXCLUDED_REPORT_KEYS = new Set([
  'customersTopByRevenue',
  'customersRevenueDistribution',
  'customersConcentrationRisk',
  'customersAtRiskQueue',
]);

const WHOLESALE_CUSTOMERS_EXCLUDED_REPORT_KEYS = new Set([
  'customersPlatoSalesMetricCards',
]);

const WHOLESALE_CUSTOMERS_REPORT_LABELS: Record<string, string> = {
  customersRetentionProxy: 'Revenue Retention Proxy (Top Accounts)',
};

// Sector 42 toggles the two customer history tables independently.
const WHOLESALE_CUSTOMERS_SPLIT_REPORT_OPTIONS: Record<string, Array<{ key: string; label: string }>> = {
  customersPlatoSalesHistoryTables: [
    { key: 'customersSalesHistoryTable', label: 'Customer Sales History' },
    { key: 'customersInvoiceVolumeHistoryTable', label: 'Customer Invoice Volume History' },
  ],
};

export const WHOLESALE_CUSTOMERS_SPLIT_PARENT_KEYS: Record<string, string> = Object.fromEntries(
  Object.entries(WHOLESALE_CUSTOMERS_SPLIT_REPORT_OPTIONS).flatMap(([parentKey, entries]) =>
    entries.map((entry) => [entry.key, parentKey] as const)
  )
);

// Rendered on the Customers page but catalogued under Inventory for other sectors.
const WHOLESALE_CUSTOMERS_EXTRA_REPORT_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'customersWipByCustomer', label: 'Open Backlog by Customer' },
];

const WHOLESALE_INVENTORY_EXCLUDED_REPORT_KEYS = new Set([
  'inventoryRetailTurns',
  'inventoryRetailProductAging',
  'customersWipByCustomer',
]);

const OPERATIONAL_HUB_SECTIONS_BY_DATATYPE_GROUP: Record<string, string> = {
  customers: 'Customers',
  'customers-sites': 'Customers / Sites',
  'ar-aging': 'AR',
  'ap-aging': 'AP',
  products: 'Products',
  'labor-scheduling': 'Labor & Scheduling',
  hiring: 'Hiring',
  payroll: 'Payroll',
  'payroll-bureau-ops': "Today's Operations",
  inventory: 'Inventory',
  cash: 'Cash',
  loans: 'Loans',
  'cap-table': 'Cap Table',
  'daily-financials': 'Daily Financials',
  'revenue-billables': 'Revenue & Billables',
  'unit-economics': 'Unit Economics',
  // Construction sector ('23') native tabs.
  'project-portfolio': 'Project Portfolio',
  'job-cost-control': 'Job Cost Control',
  'commitments-forecast': 'Commitments & Forecast',
  'billing-cash': 'Billing & Cash',
  'construction-ar': 'Construction AR',
  'construction-ap': 'Construction AP',
  'hilti-inventory': 'Inventory',
};

const FORECAST_STANDARD_REPORT_OPTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'forecastStd13WeekCashForecast', label: 'STD. 13 Week Cash Forecast', group: 'Forecast' },
  { key: 'forecastStdIncomeStatement', label: 'STD. Income Statement', group: 'Forecast' },
  { key: 'forecastStdGraphs', label: 'STD. Graphs', group: 'Forecast' },
];

const OVERVIEW_STANDARD_REPORT_OPTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'overviewStdCashConversionAnalysis', label: 'Cash Conversion Analysis', group: 'Overview' },
  { key: 'overviewStdEbitdaPerformance', label: 'EBITDA Performance', group: 'Overview' },
  { key: 'overviewStdCustomerConcentrationExposure', label: 'Customer Concentration Exposure', group: 'Overview' },
  { key: 'overviewStdExecutionVelocity', label: 'Execution Velocity', group: 'Overview' },
  { key: 'overviewStdArAging', label: 'AR Aging', group: 'Overview' },
  { key: 'overviewStdApAging', label: 'AP Aging', group: 'Overview' },
  { key: 'overviewStdCashTrend', label: 'Cash Trend', group: 'Overview' },
  { key: 'overviewStdInventory', label: 'Inventory', group: 'Overview' },
  { key: 'overviewStdRevenue', label: 'Revenue', group: 'Overview' },
  { key: 'overviewStdEbitda', label: 'EBITDA', group: 'Overview' },
];

const HEALTHCARE_OVERVIEW_REPORT_OPTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'overviewHealthcareEnterpriseReports', label: 'Enterprise Reports', group: 'Overview' },
  { key: 'overviewHealthcareRegionReports', label: 'Region Reports', group: 'Overview' },
  { key: 'overviewHealthcareServiceReports', label: 'Service Reports', group: 'Overview' },
];

const PAYROLL_BUREAU_OVERVIEW_REPORT_OPTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'overviewBureauExecutiveScorecard', label: withIsolvedHubReportName('Executive Operational Scorecard'), group: 'Overview' },
];

export type OperationalHubReportOption = { key: string; label: string; group: string };
export type OperationalHubTabCategoryOption = OperationalHubReportOption & { source: HubTabSource; moduleKey: string };
export type OperationalHubListOptions = { hasCrmSource: boolean };

export function getOperationalHubSettings(company: any): Record<string, any> {
  const uda =
    company?.userDefinedAllocations &&
    typeof company.userDefinedAllocations === 'object' &&
    !Array.isArray(company.userDefinedAllocations)
      ? company.userDefinedAllocations
      : {};
  return (
    uda?.operationalHub &&
    typeof uda.operationalHub === 'object' &&
    !Array.isArray(uda.operationalHub)
      ? uda.operationalHub
      : {}
  );
}

export function getOperationalHubConfig(company: any): Record<string, any> {
  const operationalHub = getOperationalHubSettings(company);
  const sections =
    operationalHub?.sections &&
    typeof operationalHub.sections === 'object' &&
    !Array.isArray(operationalHub.sections)
      ? operationalHub.sections
      : {};
  return sections;
}

export function getOperationalHubCustomReports(company: any): OperationalHubCustomReport[] {
  return parseOperationalHubCustomReports(getOperationalHubSettings(company)).map((report) => ({
    ...report,
    label: isIsolvedHubReportModule(report.tabKey) ? report.label : withoutIsolvedHubReportName(report.label),
  }));
}

export function getCompanyCatalogLookupArgs(company: any) {
  return {
    companyId: company?.id,
    companyName: company?.name,
    sectorCategory: String(company?.industrySectorCategory || '').trim(),
    hubConfig: getOperationalHubSettings(company),
    sections: getOperationalHubConfig(company),
  };
}

function getAssignedCatalogReportOptions(company: any, moduleKey: string, groupLabel: string): OperationalHubReportOption[] {
  return getAssignedCompanyCatalogReports({
      ...getCompanyCatalogLookupArgs(company),
      tabKey: moduleKey,
  }).map((report) => ({
      key: report.key,
      label: report.label,
      group: groupLabel,
  }));
}

export function getOperationalHubTabCategoryOptions(
  company: any,
  options: OperationalHubListOptions
): OperationalHubTabCategoryOption[] {
  return getOperationalHubTabCategories(company, { hasCrmSource: options.hasCrmSource }).map((tab) => ({
      key: `tab:${tab.moduleKey}`,
      moduleKey: tab.moduleKey,
      label: tab.label,
      group: 'Tab Categories',
      source: tab.source,
  }));
}

export function isOperationalHubTabDefaultEnabled(sectionKey: string, company: any): boolean {
  if (isReportDefaultOff(sectionKey)) return false;
  return isTabDefaultEnabledForCompany(sectionKey, company?.id);
}

export function getOperationalHubSectionOptionsForCompany(
  company: any,
  draft: Record<string, boolean> | undefined,
  options: OperationalHubListOptions
): OperationalHubReportOption[] {
  const tabOptions = getOperationalHubTabCategoryOptions(company, options);
  const selectedTabOptions = tabOptions.filter((option) => {
    const explicit = draft ? draft[option.key] : undefined;
    return explicit === undefined ? isOperationalHubTabDefaultEnabled(option.key, company) : explicit !== false;
  });
  const sectionOptionsBySelectedTab = selectedTabOptions.flatMap((option) => {
    const moduleKey = option.key.startsWith('tab:') ? option.key.slice(4) : option.key;
    if (moduleKey === 'dashboard') {
      const companySectorCategory = String(company?.industrySectorCategory || '').trim();
      const overviewOptions =
        companySectorCategory === '53'
          ? []
          : companySectorCategory === '62'
          ? HEALTHCARE_OVERVIEW_REPORT_OPTIONS
          : companySectorCategory === '54'
          ? [
              ...PAYROLL_BUREAU_OVERVIEW_REPORT_OPTIONS,
              ...OVERVIEW_STANDARD_REPORT_OPTIONS.filter((item) => !GENERIC_OVERVIEW_WIDGET_REPORT_KEYS.has(item.key)),
            ]
          : sectorHidesGenericOverviewWidgets(companySectorCategory)
          ? OVERVIEW_STANDARD_REPORT_OPTIONS.filter((item) => !GENERIC_OVERVIEW_WIDGET_REPORT_KEYS.has(item.key))
          : OVERVIEW_STANDARD_REPORT_OPTIONS;
      const assignedOverview = getAssignedCatalogReportOptions(company, moduleKey, option.label);
      const seen = new Set(overviewOptions.map((item) => item.key));
      return [
        ...overviewOptions.map((item) => ({
          ...item,
          group: option.label,
        })),
        ...assignedOverview.filter((item) => !seen.has(item.key)),
      ];
    }
    if (moduleKey === 'forecast') {
      return FORECAST_STANDARD_REPORT_OPTIONS.map((item) => ({
        ...item,
        group: option.label,
      }));
    }
    const companySectorCategory = String(company?.industrySectorCategory || '').trim();
    const defaultReports = getOperationalHubDefaultReportsForModule(moduleKey, companySectorCategory);
    if (hasExplicitSectorModuleReports(companySectorCategory, moduleKey)) {
      const assignedExtras = getAssignedCatalogReportOptions(company, moduleKey, option.label);
      const seen = new Set(defaultReports.map((item) => item.key));
      return [
        ...defaultReports.map((item) => ({
          ...item,
          group: option.label,
        })),
        ...assignedExtras.filter((item) => !seen.has(item.key)),
      ];
    }
    if (defaultReports.length > 0 && ['23', '32', '53', '54', '62'].includes(companySectorCategory)) {
      const mapped = defaultReports.map((item) => ({
        ...item,
        group: option.label,
      }));
      const seen = new Set(mapped.map((item) => item.key));
      return [
        ...mapped,
        ...getAssignedCatalogReportOptions(company, moduleKey, option.label).filter((item) => !seen.has(item.key)),
      ];
    }
    if (moduleKey === 'groups') {
      const mapped = OPERATIONAL_HUB_SECTION_OPTIONS
        .filter((item) => item.group === 'Group')
        .map((item) => ({ ...item, group: option.label }));
      const assigned = getAssignedCatalogReportOptions(company, moduleKey, option.label);
      const seen = new Set(mapped.map((item) => item.key));
      return [...mapped, ...assigned.filter((item) => !seen.has(item.key))];
    }
    const dataType = mapModuleToDataType(moduleKey);
    const sourceGroup = dataType ? OPERATIONAL_HUB_SECTIONS_BY_DATATYPE_GROUP[dataType] : null;
    const assignedExtras = getAssignedCatalogReportOptions(company, moduleKey, option.label);
    if (!sourceGroup) return assignedExtras;
    const mapped = OPERATIONAL_HUB_SECTION_OPTIONS
      .filter((item) => item.group === sourceGroup)
      .filter((item) => !isCompanySpecificReportForSector(item.key, companySectorCategory))
      .filter((item) => !['productsVendorPricing', 'vendorsVendorPricing', 'vendorsDutiesTariffs', 'vendorsSgpFreight', 'vendorsMonthlyForecast', 'vendorsForecastRollup', 'groupsMarginAnalysis', 'groupsMonthlyForecast', 'groupsForecastRollup', 'groupsMonthlyRevenue', 'groupsRevenueRollup', 'groupsYtdGap', 'hiringOpenJobs', 'hiringApplicantPipeline', 'hiringFunnelByRole', 'hiringTimeToFillByJob', 'hiringApplicantsByJob', 'hiringPostingPerformance', 'hiringOnboardingPipeline', 'lsWorkforceSummary', 'lsCompensationByRole', 'lsEmployeeCompensationRoster', 'lsHeadcountByRole', 'lsHeadcountByDepartment', 'lsLocationPayTypeMix', 'lsBillRateLevelCoverage', 'lsPtoBalances'].includes(item.key))
      .filter((item) => companySectorCategory !== '42' || moduleKey !== 'orders_sales' || !WHOLESALE_ORDERS_SALES_EXCLUDED_REPORT_KEYS.has(item.key))
      .filter((item) => companySectorCategory !== '42' || moduleKey !== 'customers' || !WHOLESALE_CUSTOMERS_EXCLUDED_REPORT_KEYS.has(item.key))
      .filter((item) => companySectorCategory !== '42' || moduleKey !== 'inventory' || !WHOLESALE_INVENTORY_EXCLUDED_REPORT_KEYS.has(item.key))
      .filter((item) => companySectorCategory === '45' || !RETAIL_ONLY_PRODUCT_REPORT_KEYS.has(item.key))
      .filter((item) => !isReportExcludedForSector(item.key, companySectorCategory))
      .flatMap((item) => {
        if (companySectorCategory !== '42' || moduleKey !== 'customers') return [item];
        const split = WHOLESALE_CUSTOMERS_SPLIT_REPORT_OPTIONS[item.key];
        if (split) return split.map((entry) => ({ ...entry, group: item.group }));
        return [{ ...item, label: WHOLESALE_CUSTOMERS_REPORT_LABELS[item.key] || item.label }];
      })
      .concat(
        companySectorCategory === '42' && moduleKey === 'customers'
          ? WHOLESALE_CUSTOMERS_EXTRA_REPORT_OPTIONS.map((entry) => ({ ...entry, group: sourceGroup }))
          : []
      )
      .map((item) => ({
        ...item,
        group: option.label,
      }));
    const seen = new Set(mapped.map((item) => item.key));
    return [...mapped, ...assignedExtras.filter((item) => !seen.has(item.key))];
  });
  const customReportOptionsBySelectedTab = selectedTabOptions.flatMap((option) => {
    const moduleKey = option.key.startsWith('tab:') ? option.key.slice(4) : option.key;
    return getOperationalHubCustomReports(company)
      .filter((report) => report.tabKey === moduleKey)
      .map((report) => ({
        key: `customReport:${report.id}`,
        label: report.scope === 'global' ? `${report.label} (global)` : report.label,
        group: option.label,
      }));
  });
  return [...tabOptions, ...sectionOptionsBySelectedTab, ...customReportOptionsBySelectedTab];
}
