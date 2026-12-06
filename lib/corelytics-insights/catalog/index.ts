import { benchmarkReportFields, isIndustryBenchmarkField } from '@/lib/benchmarks/insights-fields';
import { financialReportFields } from '@/lib/custom-reports/report-data-catalog';
import { reportDatasets, type ReportDataset, type ReportDatasetColumn } from '@/lib/custom-reports/report-datasets';
import type {
  CatalogAggregation,
  CatalogDataset,
  CatalogDatasetKind,
  CatalogField,
  CatalogPeriodBehavior,
  CatalogSnapshot,
} from './types';

export * from './types';

export const FINANCIAL_DATASET_ID = 'financial_metrics';
export const INCOME_STATEMENT_BENCHMARK_DATASET_ID = 'income_statement_benchmarks';
export const VENDOR_DUTIES_TARIFFS_DATASET_ID = 'vendor_duties_tariffs';
export const PRODUCT_MONTHLY_REVENUE_DATASET_ID = 'product_monthly_revenue';
export const PRODUCT_MONTHLY_FORECAST_DATASET_ID = 'product_monthly_forecast';
export const VENDOR_MONTHLY_FORECAST_DATASET_ID = 'vendor_monthly_forecast';
export const VENDOR_ITEM_PRICES_DATASET_ID = 'vendor_item_prices';
export const CUSTOMER_CONTRACT_PRICES_DATASET_ID = 'customer_contract_prices';
export const PRODUCT_SHIPMENTS_DATASET_ID = 'product_shipments';
export const PART_MARGIN_DATASET_ID = 'part_margin';
export const VENDOR_PURCHASE_COSTS_DATASET_ID = 'vendor_purchase_costs';
export const CUSTOMER_ORDER_HISTORY_DATASET_ID = 'customer_order_history';
export const CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID = 'customer_group_order_history';
export const GL_TRANSACTION_DATASET_ID = 'gl_transactions';
export const AP_TRANSACTION_DATASET_ID = 'ap_transactions';
export const HUBSPOT_DATASET_IDS = {
  deals: 'hubspot_deals',
  companies: 'hubspot_companies',
  contacts: 'hubspot_contacts',
  activities: 'hubspot_activities',
} as const;

/**
 * Fields that identify or describe a person, contact details, compensation, or
 * account numbers. Keyed by dataset id; `*` applies to every dataset.
 */
const SENSITIVE_FIELDS: Record<string, string[]> = {
  '*': ['email', 'phone', 'accountNumber'],
  workforce_employee_roster: ['employeeName', 'annualCost', 'monthlyCost'],
  hiring_applicants: ['applicantName'],
};

/**
 * `monthly_financials` reads MonthlyFinancial directly. `financial_metrics` is the
 * canonical financial dataset (same loader and formulas as the existing financial
 * reports), so only it is offered to the planner.
 */
const UNLISTED_DATASETS = new Set(['monthly_financials']);

const SNAPSHOT_FIELD = 'snapshotDate';

const SNAPSHOT_RECORD_KEYS: Record<string, string[]> = {
  customer_orders: ['orderId', 'lineId', 'customerName'],
  sales_invoice_headers: ['orderId', 'invoiceNo'],
};

/**
 * Point-in-time tables: each snapshot date is the full state as of that day.
 * Customer and product sales snapshots are per-period activity, so their dates are not repeats.
 */
const POINT_IN_TIME_SNAPSHOTS = new Set([
  'customer_open_invoices',
  'ap_open_bills',
  'inventory',
  'vendors',
  'cash_accounts',
  'ar_aging',
  'ap_aging',
]);

const NUMERIC_AGGREGATIONS: CatalogAggregation[] = ['sum', 'avg', 'min', 'max', 'count'];
const TEXT_AGGREGATIONS: CatalogAggregation[] = ['count', 'count_distinct'];
const UNIT_CURRENCY_FIELDS = new Set(['unitPrice', 'unitCost', 'avgCost']);

function datasetKind(dataset: ReportDataset): CatalogDatasetKind {
  if (dataset.id === 'workforce_employee_roster') return 'bamboohr_roster';
  if (dataset.id === 'workforce_departments') return 'bamboohr_departments';
  if (dataset.id === 'hiring_applicants') return 'bamboohr_hiring';
  return 'table';
}

function isSensitive(datasetId: string, key: string): boolean {
  return SENSITIVE_FIELDS['*'].includes(key) || (SENSITIVE_FIELDS[datasetId] || []).includes(key);
}

function columnFormat(column: ReportDatasetColumn): CatalogField['format'] {
  if (UNIT_CURRENCY_FIELDS.has(column.key)) return 'unitCurrency';
  if (column.type === 'currency') return 'currency';
  if (column.type === 'percent') return 'percent';
  if (column.type === 'number') return 'number';
  return undefined;
}

function toCatalogField(dataset: ReportDataset, column: ReportDatasetColumn): CatalogField {
  const numeric = column.type === 'number' || column.type === 'currency' || column.type === 'percent';
  return {
    key: column.key,
    label: column.label,
    type: column.type,
    role: column.type === 'date' ? 'date' : numeric ? 'measure' : 'dimension',
    synonyms: column.aliases || [],
    sensitivity: isSensitive(dataset.id, column.key) ? 'sensitive' : 'normal',
    aggregations: numeric ? NUMERIC_AGGREGATIONS : TEXT_AGGREGATIONS,
    defaultAggregation: numeric ? (column.type === 'percent' ? 'avg' : 'sum') : undefined,
    format: columnFormat(column),
    sqlExpression: column.sqlExpression,
  };
}

function datasetSnapshot(dataset: ReportDataset, kind: CatalogDatasetKind): CatalogSnapshot | undefined {
  if (kind !== 'table' || !dataset.columns.some((column) => column.key === SNAPSHOT_FIELD)) return undefined;
  const keys = SNAPSHOT_RECORD_KEYS[dataset.id];
  if (keys) return { field: SNAPSHOT_FIELD, latest: 'per_key', keys };
  if (POINT_IN_TIME_SNAPSHOTS.has(dataset.id)) return { field: SNAPSHOT_FIELD, latest: 'latest_date' };
  return undefined;
}

const CUSTOMER_GROUP_FIELD: CatalogField = {
  key: 'customerGroup',
  label: 'Customer group',
  type: 'text',
  role: 'dimension',
  synonyms: ['group', 'customer group', 'parent customer', 'corporate customer'],
  sensitivity: 'normal',
  aggregations: TEXT_AGGREGATIONS,
  resolver: 'customerGroup',
};
const CUSTOMER_GROUP_ENTITY_FILTER = { field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group'] };

/** Tables keyed by customer number and name get the company's customer group as a field. */
function withCustomerGroup(dataset: CatalogDataset): CatalogDataset {
  const keys = new Set(dataset.fields.map((field) => field.key));
  if (dataset.kind !== 'table' || !keys.has('customerId') || !keys.has('customerName') || keys.has('customerGroup')) return dataset;
  const nameIndex = dataset.fields.findIndex((field) => field.key === 'customerName');
  return {
    ...dataset,
    fields: [...dataset.fields.slice(0, nameIndex + 1), CUSTOMER_GROUP_FIELD, ...dataset.fields.slice(nameIndex + 1)],
    entityFilters: [...dataset.entityFilters, CUSTOMER_GROUP_ENTITY_FILTER],
  };
}

function toCatalogDataset(dataset: ReportDataset): CatalogDataset {
  return withCustomerGroup(toBaseCatalogDataset(dataset));
}

function toBaseCatalogDataset(dataset: ReportDataset): CatalogDataset {
  const kind = datasetKind(dataset);
  return {
    id: dataset.id,
    label: dataset.label,
    description: dataset.description,
    synonyms: dataset.aliases,
    kind,
    table: kind === 'table' ? dataset.tableName : undefined,
    dateField: dataset.dateField,
    frequencyField: dataset.frequencyField,
    snapshot: datasetSnapshot(dataset, kind),
    fields: dataset.columns.map((column) => toCatalogField(dataset, column)),
    entityFilters: (dataset.entityFilters || []).map((filter) => ({
      field: filter.field,
      entityType: filter.entityType,
      synonyms: filter.aliases,
    })),
    defaults: {
      columns: dataset.defaultColumns,
      sort: dataset.defaultSort,
      limit: dataset.defaultLimit,
      maxLimit: dataset.maxPreviewLimit,
    },
    supportsAggregate: kind === 'table',
    supportsDetail: true,
    listed: !UNLISTED_DATASETS.has(dataset.id),
    freshness: kind === 'table'
      ? { kind: 'table_created_at', table: dataset.tableName }
      : { kind: 'bamboohr' },
  };
}

const FINANCIAL_PERIOD_BEHAVIOR: Record<string, CatalogPeriodBehavior> = {
  cash: 'balance',
  ar: 'balance',
  ap: 'balance',
  inventory: 'balance',
  loc: 'balance',
  totalAssets: 'balance',
  totalLiab: 'balance',
  totalEquity: 'balance',
  grossMarginPct: 'ratio',
  ebitdaMarginPct: 'ratio',
  interestExpenseToRevenuePct: 'ratio',
};

function buildFinancialDataset(): CatalogDataset {
  const fields: CatalogField[] = [
    {
      key: 'monthDate',
      label: 'Month',
      type: 'date',
      role: 'date',
      synonyms: ['month', 'period', 'date'],
      sensitivity: 'normal',
      aggregations: [],
    },
    ...financialReportFields.map((item): CatalogField => ({
      key: item.field,
      label: item.label,
      type: item.format === 'percent' ? 'percent' : item.format === 'currency' ? 'currency' : 'number',
      role: 'measure',
      synonyms: [item.label.toLowerCase()],
      sensitivity: 'normal',
      aggregations: ['sum'],
      defaultAggregation: 'sum',
      format: item.format,
      periodBehavior: FINANCIAL_PERIOD_BEHAVIOR[item.field] || 'flow',
    })),
    ...benchmarkReportFields.map((item): CatalogField => {
      const industry = isIndustryBenchmarkField(item.field);
      return {
        key: item.field,
        label: item.label,
        type: item.format === 'percent' ? 'percent' : 'number',
        role: 'measure',
        synonyms: industry
          ? [item.label.toLowerCase(), 'industry', 'industry benchmark', 'peer', 'peers', 'industry average']
          : [item.label.toLowerCase(), 'company ratio', 'common size'],
        sensitivity: 'normal',
        aggregations: ['sum'],
        defaultAggregation: 'sum',
        format: item.format,
        periodBehavior: 'ratio',
      };
    }),
  ];
  return {
    id: FINANCIAL_DATASET_ID,
    label: 'Financial Metrics',
    description: 'Monthly income statement and balance sheet metrics with derived gross profit, EBITDA, net income, and margins. Same source and formulas as the financial reports. Also has industry benchmark comparisons ("bench_*" fields): the company\'s income statement lines as % of revenue, balance sheet lines as % of total assets, and financial ratios, each next to the matching industry benchmark ("bench_*_industry" fields) for the company\'s NAICS industry and asset-size bracket. Company benchmark values use trailing-12-month flows and month-end balances; industry values are 5-year figures and are the same every month.',
    synonyms: ['financials', 'income statement', 'p&l', 'profit and loss', 'balance sheet', 'ebitda', 'margin', 'revenue trend', 'benchmark', 'industry', 'peers', 'common size', 'ratios'],
    kind: 'financial',
    dateField: 'monthDate',
    fields,
    entityFilters: [],
    defaults: {
      columns: ['monthDate', 'revenue', 'grossProfit', 'ebitda', 'netIncome'],
      sort: [{ field: 'monthDate', direction: 'asc' }],
      limit: 120,
      maxLimit: 120,
    },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'financial' },
  };
}

function buildIncomeStatementBenchmarkDataset(): CatalogDataset {
  return {
    id: INCOME_STATEMENT_BENCHMARK_DATASET_ID,
    label: 'Current Income Statement Benchmarks',
    description: 'The latest available income-statement benchmark comparison: company percentage of revenue, industry five-year percentage, variance, and assessment for every income-statement line.',
    synonyms: ['income statement benchmark', 'p&l benchmark', 'industry comparison', 'common size'],
    kind: 'benchmark_comparison',
    fields: [
      { key: 'line', label: 'Income statement line', type: 'text', role: 'dimension', synonyms: ['metric', 'line item'], sensitivity: 'normal', aggregations: [] },
      { key: 'company', label: 'Company % of revenue', type: 'percent', role: 'measure', synonyms: ['company', 'your value'], sensitivity: 'normal', aggregations: [] },
      { key: 'industry', label: 'Industry % of revenue', type: 'percent', role: 'measure', synonyms: ['industry', 'benchmark'], sensitivity: 'normal', aggregations: [] },
      { key: 'difference', label: 'Difference', type: 'percent', role: 'measure', synonyms: ['variance', 'difference'], sensitivity: 'normal', aggregations: [] },
      { key: 'assessment', label: 'Assessment', type: 'text', role: 'dimension', synonyms: ['assessment'], sensitivity: 'normal', aggregations: [] },
    ],
    entityFilters: [],
    defaults: { columns: ['line', 'company', 'industry', 'difference', 'assessment'], sort: [], limit: 20, maxLimit: 20 },
    supportsAggregate: false,
    supportsDetail: true,
    // This is a fixed, deterministic layout for the Ask request, not a general AI dataset.
    listed: false,
    freshness: { kind: 'financial' },
  };
}

function buildVendorDutiesTariffsDataset(): CatalogDataset {
  return {
    id: VENDOR_DUTIES_TARIFFS_DATASET_ID,
    label: 'Vendor Duties & Tariffs',
    description: 'Duty and tariff dollars by the primary vendor for each imported item. Vendors can be ranked by associated item volume, while the chart shows separate duty and tariff amounts.',
    synonyms: ['duties', 'tariffs', 'duty costs', 'tariff costs', 'import costs', 'vendor duties', 'vendor tariffs'],
    kind: 'table',
    table: 'CompanyItemDutyApplication',
    dateField: 'eventDate',
    fields: [
      { key: 'vendorName', label: 'Vendor', type: 'text', role: 'dimension', synonyms: ['vendor', 'supplier'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'], sqlExpression: `''` },
      { key: 'quantity', label: 'Volume', type: 'number', role: 'measure', synonyms: ['quantity', 'units', 'volume'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'] },
      { key: 'dutyAmount', label: 'Duty amount', type: 'currency', role: 'measure', synonyms: ['duty', 'duties', 'duty dollars'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
      { key: 'tariffAmount', label: 'Tariff amount', type: 'currency', role: 'measure', synonyms: ['tariff', 'tariffs', 'tariff dollars'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
      { key: 'eventDate', label: 'Activity date', type: 'date', role: 'date', synonyms: ['date', 'month', 'period'], sensitivity: 'normal', aggregations: [] },
    ],
    entityFilters: [{ field: 'vendorName', entityType: 'vendor', synonyms: ['vendor', 'supplier'] }],
    defaults: { columns: ['vendorName', 'quantity', 'dutyAmount', 'tariffAmount'], sort: [{ field: 'dutyAmount', direction: 'desc' }], limit: 10, maxLimit: 100 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'CompanyItemDutyApplication' },
  };
}

/**
 * CustomerOrderLineSnapshot represents the current open-order backlog. Filled
 * lines are moved to this table by the Infor sync and retain their order date,
 * so it is the reliable source for historical order trends.
 */
function buildCustomerOrderHistoryDataset(): CatalogDataset {
  const orderColumns = reportDatasets.find((dataset) => dataset.id === 'customer_orders')?.columns || [];
  return {
    id: CUSTOMER_ORDER_HISTORY_DATASET_ID,
    label: 'Completed Customer Orders',
    description: 'Historical completed customer order lines, dated by order date, including order values and order identifiers.',
    synonyms: ['completed orders', 'filled orders', 'historical orders', 'order history'],
    kind: 'table',
    table: 'CustomerOrderLineFilled',
    dateField: 'orderDate',
    fields: orderColumns
      .filter((column) => column.key !== 'snapshotDate' && column.key !== 'frequency')
      .map((column) => toCatalogField({ id: CUSTOMER_ORDER_HISTORY_DATASET_ID } as ReportDataset, column)),
    entityFilters: [{ field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] }],
    defaults: {
      columns: ['orderId', 'lineId', 'orderDate', 'customerName', 'itemName', 'sku', 'contractValue'],
      sort: [{ field: 'orderDate', direction: 'desc' }],
      limit: 250,
      maxLimit: 500,
    },
    supportsAggregate: true,
    supportsDetail: true,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'CustomerOrderLineFilled' },
  };
}

function buildCustomerGroupOrderHistoryDataset(): CatalogDataset {
  return {
    id: CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID,
    label: 'Customer Group Orders',
    description: 'Historical completed customer orders, with customer-group membership resolved from the company group configuration.',
    synonyms: ['customer group orders', 'group orders', 'orders by customer group'],
    kind: 'table',
    table: 'CustomerOrderLineFilled',
    dateField: 'orderDate',
    fields: [
      { key: 'orderDate', label: 'Order Date', type: 'date', role: 'date', synonyms: ['order date', 'date'], sensitivity: 'normal', aggregations: [] },
      { key: 'customerGroup', label: 'Customer Group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'], sqlExpression: 'NULL' },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'orderId', label: 'Order ID', type: 'text', role: 'dimension', synonyms: ['order', 'order number'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'contractValue', label: 'Order Value', type: 'currency', role: 'measure', synonyms: ['order value', 'value'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
    ],
    entityFilters: [{ field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group'] }],
    defaults: { columns: ['orderDate', 'customerGroup', 'customerName', 'orderId', 'contractValue'], sort: [{ field: 'orderDate', direction: 'desc' }], limit: 250, maxLimit: 500 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'CustomerOrderLineFilled' },
  };
}

function buildGlTransactionDataset(): CatalogDataset {
  return {
    id: GL_TRANSACTION_DATASET_ID,
    label: 'General Ledger Transactions',
    description: 'Posted general-ledger activity by accounting date, account, category, site, and debit/credit amounts.',
    synonyms: ['general ledger', 'gl', 'ledger transactions', 'journal entries'],
    kind: 'table',
    table: 'GLTransactionFact',
    dateField: 'transDate',
    fields: [
      { key: 'transDate', label: 'Transaction Date', type: 'date', role: 'date', synonyms: ['date', 'accounting date'], sensitivity: 'normal', aggregations: [] },
      { key: 'accountId', label: 'Account ID', type: 'text', role: 'dimension', synonyms: ['account', 'account number'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'accountName', label: 'Account', type: 'text', role: 'dimension', synonyms: ['account name'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'accountType', label: 'Account Type', type: 'text', role: 'dimension', synonyms: ['account type'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'accountCategory', label: 'Account Category', type: 'text', role: 'dimension', synonyms: ['account category', 'category'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'site', label: 'Site', type: 'text', role: 'dimension', synonyms: ['site', 'location'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'signedAmount', label: 'Signed Amount', type: 'currency', role: 'measure', synonyms: ['amount', 'net amount'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
      { key: 'debitAmount', label: 'Debit Amount', type: 'currency', role: 'measure', synonyms: ['debit', 'debits'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
      { key: 'creditAmount', label: 'Credit Amount', type: 'currency', role: 'measure', synonyms: ['credit', 'credits'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
    ],
    entityFilters: [{ field: 'accountName', entityType: 'account', synonyms: ['account'] }, { field: 'site', entityType: 'site', synonyms: ['site', 'location'] }],
    defaults: { columns: ['transDate', 'accountName', 'signedAmount'], sort: [{ field: 'transDate', direction: 'desc' }], limit: 250, maxLimit: 500 },
    supportsAggregate: true,
    supportsDetail: true,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'GLTransactionFact' },
  };
}

function buildApTransactionDataset(): CatalogDataset {
  return {
    id: AP_TRANSACTION_DATASET_ID,
    label: 'AP Transactions',
    description: 'Accounts-payable voucher, payment, and adjustment events by accounting date and vendor.',
    synonyms: ['ap transactions', 'payable transactions', 'vendor invoices', 'vendor payments'],
    kind: 'table',
    table: 'APTransactionFact',
    dateField: 'eventDate',
    fields: [
      { key: 'eventDate', label: 'Event Date', type: 'date', role: 'date', synonyms: ['date', 'accounting date'], sensitivity: 'normal', aggregations: [] },
      { key: 'vendorId', label: 'Vendor ID', type: 'text', role: 'dimension', synonyms: ['vendor number'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'vendorName', label: 'Vendor', type: 'text', role: 'dimension', synonyms: ['vendor', 'supplier'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'transType', label: 'Transaction Type', type: 'text', role: 'dimension', synonyms: ['type'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'apAcct', label: 'AP Account', type: 'text', role: 'dimension', synonyms: ['ap account'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'invoiceAmount', label: 'Invoice Amount', type: 'currency', role: 'measure', synonyms: ['invoice amount', 'amount'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
      { key: 'normalizedAmount', label: 'Normalized Amount', type: 'currency', role: 'measure', synonyms: ['signed amount', 'net amount'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
    ],
    entityFilters: [{ field: 'vendorName', entityType: 'vendor', synonyms: ['vendor', 'supplier'] }],
    defaults: { columns: ['eventDate', 'vendorName', 'transType', 'invoiceAmount'], sort: [{ field: 'eventDate', direction: 'desc' }], limit: 250, maxLimit: 500 },
    supportsAggregate: true,
    supportsDetail: true,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'APTransactionFact' },
  };
}

function buildProductMonthlyRevenueDataset(): CatalogDataset {
  return {
    id: PRODUCT_MONTHLY_REVENUE_DATASET_ID,
    label: 'Product Monthly Revenue',
    description: 'Actual revenue by month, customer, customer group, and product SKU from the company product revenue report. Only covers the years loaded into that report (often just the current year), so use product_shipments for longer history or year-over-year comparisons.',
    synonyms: ['product revenue', 'monthly product revenue', 'sku revenue', 'revenue by product', 'revenue by customer group'],
    kind: 'table',
    table: 'ProductRevenueLine',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Month', type: 'date', role: 'date', synonyms: ['month', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: `NULL` },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client', 'account'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'productionType', label: 'Production type', type: 'text', role: 'dimension', synonyms: ['production type'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'actualRevenue', label: 'Actual revenue', type: 'currency', role: 'measure', synonyms: ['revenue', 'sales', 'actual sales'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum', format: 'currency' },
    ],
    entityFilters: [
      { field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['monthDate', 'customerName', 'itemSku', 'actualRevenue'], sort: [{ field: 'monthDate', direction: 'asc' }], limit: 120, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'ProductRevenueLine' },
  };
}

function buildProductMonthlyForecastDataset(): CatalogDataset {
  return {
    id: PRODUCT_MONTHLY_FORECAST_DATASET_ID,
    label: 'Product Monthly Forecast',
    description: 'Monthly product forecast, SGP forecast, adjusted forecast, and actual quantities by customer and product SKU.',
    synonyms: ['product forecast', 'monthly forecast', 'forecast versus actual', 'product actual quantity', 'sgp forecast'],
    kind: 'table',
    table: 'ProductRevenueForecastLine',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Month', type: 'date', role: 'date', synonyms: ['month', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: `NULL` },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client', 'account'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'productionType', label: 'Production type', type: 'text', role: 'dimension', synonyms: ['production type'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'statusFlag', label: 'Status', type: 'text', role: 'dimension', synonyms: ['status', 'lost', 'new'], sensitivity: 'normal', aggregations: ['count', 'count_distinct'] },
      { key: 'forecastQty', label: 'Forecast quantity', type: 'number', role: 'measure', synonyms: ['forecast', 'forecast quantity', 'estimated quantity'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum' },
      { key: 'sgpForecastQty', label: 'SGP forecast quantity', type: 'number', role: 'measure', synonyms: ['sgp forecast', 'sgp quantity'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum' },
      { key: 'adjustedQty', label: 'Adjusted forecast quantity', type: 'number', role: 'measure', synonyms: ['adjusted forecast', 'adjusted quantity'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum' },
      { key: 'actualQty', label: 'Actual quantity', type: 'number', role: 'measure', synonyms: ['actual', 'actual quantity', 'shipped quantity'], sensitivity: 'normal', aggregations: ['sum', 'avg', 'min', 'max', 'count'], defaultAggregation: 'sum' },
    ],
    entityFilters: [{ field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] }, { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] }],
    defaults: { columns: ['monthDate', 'customerName', 'itemSku', 'forecastQty', 'actualQty'], sort: [{ field: 'monthDate', direction: 'asc' }], limit: 120, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'latest_of', sources: [{ table: 'ProductRevenueForecastLine', column: 'updatedAt' }, { table: 'InforShipmentFact', column: 'pulledAt' }] },
  };
}

function buildVendorMonthlyForecastDataset(): CatalogDataset {
  return {
    id: VENDOR_MONTHLY_FORECAST_DATASET_ID,
    label: 'Vendor Monthly Forecast',
    description: 'Monthly forecast purchase quantities and actual quantities by vendor, customer, customer group, and product SKU, from the Vendor Monthly Forecast report.',
    synonyms: ['vendor forecast', 'purchase forecast', 'forecast by vendor', 'supplier forecast', 'vendor demand', 'forecast purchases'],
    kind: 'table',
    table: 'VendorMonthlyForecastLine',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Month', type: 'date', role: 'date', synonyms: ['month', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: `NULL` },
      { key: 'vendorName', label: 'Vendor', type: 'text', role: 'dimension', synonyms: ['vendor', 'supplier'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client', 'account'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'productionType', label: 'Production type', type: 'text', role: 'dimension', synonyms: ['production type', 'mto', 'planned'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'statusFlag', label: 'Status', type: 'text', role: 'dimension', synonyms: ['status', 'lost', 'new'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'forecastQty', label: 'Forecast quantity', type: 'number', role: 'measure', synonyms: ['forecast', 'forecast quantity', 'forecast units'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum' },
      { key: 'actualQty', label: 'Actual quantity', type: 'number', role: 'measure', synonyms: ['actual', 'actual quantity', 'shipped quantity'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum' },
    ],
    entityFilters: [
      { field: 'vendorName', entityType: 'vendor', synonyms: ['vendor', 'supplier'] },
      { field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['monthDate', 'vendorName', 'itemSku', 'forecastQty', 'actualQty'], sort: [{ field: 'monthDate', direction: 'asc' }], limit: 120, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'VendorMonthlyForecastLine' },
  };
}

function buildVendorItemPricesDataset(): CatalogDataset {
  const unitCost = (key: string, label: string, synonyms: string[], sqlExpression?: string): CatalogField => ({
    key, label, type: 'currency', role: 'measure', synonyms, sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'avg', format: 'unitCurrency', sqlExpression,
  });
  const dollars = (key: string, label: string, synonyms: string[], sqlExpression: string): CatalogField => ({
    key, label, type: 'currency', role: 'measure', synonyms, sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format: 'currency', sqlExpression,
  });
  return {
    id: VENDOR_ITEM_PRICES_DATASET_ID,
    label: 'Vendor Item Prices',
    description: 'Current vendor contract cost per unit for each item and its primary vendor, with any proposed new cost and approval status from the Vendor Pricing report, and the item\'s forecast quantity for the year. Forecast spend fields multiply forecast quantity by unit cost. One row per item; this is the current state, not history. For unit cost over time, use Vendor Purchase Costs.',
    synonyms: ['vendor pricing', 'vendor prices', 'vendor cost', 'item cost', 'purchase price', 'contract cost', 'price increase', 'cost increase', 'new cost'],
    kind: 'table',
    table: 'VendorItemPrice',
    dateField: 'currentCostEffectiveDate',
    fields: [
      { key: 'currentCostEffectiveDate', label: 'Current cost effective date', type: 'date', role: 'date', synonyms: ['effective date', 'price date'], sensitivity: 'normal', aggregations: [] },
      { key: 'vendorName', label: 'Vendor', type: 'text', role: 'dimension', synonyms: ['vendor', 'supplier'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'vendorId', label: 'Vendor ID', type: 'text', role: 'dimension', synonyms: ['vendor number'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'approvalStatus', label: 'New cost approval', type: 'text', role: 'dimension', synonyms: ['approval', 'approval status', 'approved'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'newCostStartDate', label: 'New cost start date', type: 'text', role: 'dimension', synonyms: ['new cost start'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: `to_char("newCostStartDate", 'YYYY-MM-DD')` },
      unitCost('currentCost', 'Current unit cost', ['current cost', 'unit cost', 'contract cost', 'price']),
      unitCost('newCost', 'New unit cost', ['new cost', 'proposed cost', 'new price']),
      unitCost('costChange', 'Unit cost change', ['cost change', 'price change', 'increase'], `"newCost" - "currentCost"`),
      { key: 'costChangePct', label: 'Unit cost change %', type: 'percent', role: 'measure', synonyms: ['cost change percent', 'price increase percent', 'percent increase'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'avg', format: 'percent', sqlExpression: `("newCost" - "currentCost") / NULLIF("currentCost", 0)` },
      { key: 'forecastQty', label: 'Forecast quantity', type: 'number', role: 'measure', synonyms: ['forecast quantity', 'forecast units', 'annual quantity'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format: 'number' },
      dollars('forecastSpendCurrent', 'Forecast spend at current cost', ['forecast spend', 'annual spend', 'purchase spend'], `"forecastQty" * "currentCost"`),
      dollars('forecastSpendNew', 'Forecast spend at new cost', ['spend at new cost'], `"forecastQty" * COALESCE("newCost", "currentCost")`),
      dollars('forecastSpendChange', 'Forecast spend change', ['cost impact', 'price increase impact', 'spend impact'], `"forecastQty" * (COALESCE("newCost", "currentCost") - "currentCost")`),
    ],
    entityFilters: [
      { field: 'vendorName', entityType: 'vendor', synonyms: ['vendor', 'supplier'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['itemSku', 'vendorName', 'currentCost', 'newCost', 'approvalStatus', 'forecastQty'], sort: [{ field: 'itemSku', direction: 'asc' }], limit: 250, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: true,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'VendorItemPrice' },
  };
}

function buildCustomerContractPricesDataset(): CatalogDataset {
  return {
    id: CUSTOMER_CONTRACT_PRICES_DATASET_ID,
    label: 'Customer Contract Prices',
    description: 'Current selling price per unit by customer group and product SKU: the contract price (from the latest Infor customer order line or the price workbook) and the SGP price. Uses the latest year on file for each group and product.',
    synonyms: ['contract price', 'customer price', 'selling price', 'sell price', 'sgp price', 'price list'],
    kind: 'table',
    table: 'ProductRevenuePrice',
    dateField: 'contractPriceAsOf',
    snapshot: { field: 'year', latest: 'per_key', keys: ['customerGroup', 'itemSku'] },
    fields: [
      { key: 'contractPriceAsOf', label: 'Price as of', type: 'date', role: 'date', synonyms: ['price date', 'as of'], sensitivity: 'normal', aggregations: [] },
      { key: 'year', label: 'Price year', type: 'text', role: 'dimension', synonyms: ['year'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: `"year"::text` },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group', 'customer'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'contractPriceSource', label: 'Price source', type: 'text', role: 'dimension', synonyms: ['source'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'contractPrice', label: 'Contract price', type: 'currency', role: 'measure', synonyms: ['contract price', 'price', 'selling price'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'avg', format: 'unitCurrency' },
      { key: 'sgpPrice', label: 'SGP price', type: 'currency', role: 'measure', synonyms: ['sgp price', 'sgp'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'avg', format: 'unitCurrency' },
    ],
    entityFilters: [
      { field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group', 'customer'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['customerGroup', 'itemSku', 'contractPrice', 'sgpPrice', 'contractPriceAsOf'], sort: [{ field: 'customerGroup', direction: 'asc' }], limit: 250, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: true,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'ProductRevenuePrice' },
  };
}

function buildProductShipmentsDataset(): CatalogDataset {
  const quantity = (key: string, label: string, synonyms: string[]): CatalogField => ({
    key, label, type: 'number', role: 'measure', synonyms, sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format: 'number', sqlExpression: 'NULL',
  });
  return {
    id: PRODUCT_SHIPMENTS_DATASET_ID,
    label: 'Product Shipments',
    description: 'Every shipped order line from Infor, by ship month, customer, customer group, and product SKU, with quantity shipped, returns, shipped value (net quantity times order price), and average unit price. Covers all items and customers across the full shipment history, so use it for item-by-customer and item-by-group sales history.',
    synonyms: ['shipments', 'shipped', 'units shipped', 'sales by item', 'items by customer', 'items by customer group', 'product sales history', 'what customers buy'],
    kind: 'table',
    table: 'InforShipmentFact',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Ship month', type: 'date', role: 'date', synonyms: ['month', 'ship date', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: 'NULL' },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client', 'account'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'customerPartNumber', label: 'Customer part number', type: 'text', role: 'dimension', synonyms: ['customer part', 'customer part number'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      quantity('qtyShipped', 'Quantity shipped', ['shipped', 'units shipped', 'quantity', 'volume']),
      quantity('qtyReturned', 'Quantity returned', ['returns', 'returned']),
      quantity('netQty', 'Net quantity', ['net units', 'net quantity']),
      { key: 'shippedValue', label: 'Shipped value', type: 'currency', role: 'measure', synonyms: ['revenue', 'sales', 'shipped dollars', 'value'], sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format: 'currency', sqlExpression: 'NULL' },
      { key: 'avgUnitPrice', label: 'Average unit price', type: 'currency', role: 'measure', synonyms: ['unit price', 'average price', 'price'], sensitivity: 'normal', aggregations: ['avg'], defaultAggregation: 'avg', format: 'unitCurrency', sqlExpression: 'NULL' },
    ],
    entityFilters: [
      { field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] },
      { field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['monthDate', 'customerName', 'itemSku', 'qtyShipped', 'shippedValue'], sort: [{ field: 'monthDate', direction: 'asc' }], limit: 120, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'InforShipmentFact' },
  };
}

function buildPartMarginDataset(): CatalogDataset {
  const measure = (key: string, label: string, synonyms: string[], format: 'currency' | 'number'): CatalogField => ({
    key, label, type: format, role: 'measure', synonyms, sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format, sqlExpression: 'NULL',
  });
  const ratio = (key: string, label: string, synonyms: string[], format: 'unitCurrency' | 'percent'): CatalogField => ({
    key, label, type: format === 'percent' ? 'percent' : 'currency', role: 'measure', synonyms, sensitivity: 'normal', aggregations: ['avg'], defaultAggregation: 'avg', format, sqlExpression: 'NULL',
  });
  return {
    id: PART_MARGIN_DATASET_ID,
    label: 'Part Margin',
    description: 'Gross margin by part for each customer and customer group: shipped revenue and volume from Infor shipments, the customer group\'s current contract price, and the primary vendor\'s current unit cost. Vendor cost and gross margin cover only shipments whose part has a vendor cost on file. Contract margin % compares the contract price with the vendor unit cost. Use this for margin by SKU, margin against revenue, or contract price versus vendor cost.',
    synonyms: ['part margin', 'sku margin', 'margin by part', 'margin by product', 'gross margin by sku', 'contract price vs vendor cost', 'profitability by part'],
    kind: 'table',
    table: 'InforShipmentFact',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Ship month', type: 'date', role: 'date', synonyms: ['month', 'ship date', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: 'NULL' },
      { key: 'customerName', label: 'Customer', type: 'text', role: 'dimension', synonyms: ['customer', 'client', 'account'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS },
      measure('shippedValue', 'Revenue', ['revenue', 'sales', 'shipped value'], 'currency'),
      measure('netQty', 'Volume', ['volume', 'units', 'quantity', 'net quantity'], 'number'),
      measure('vendorCost', 'Vendor cost', ['cost', 'cogs', 'vendor cost'], 'currency'),
      measure('grossMargin', 'Gross margin', ['gross margin', 'margin dollars', 'gross profit'], 'currency'),
      ratio('grossMarginPct', 'Gross margin %', ['margin percent', 'gross margin percent', 'margin rate'], 'percent'),
      ratio('avgUnitPrice', 'Average selling price', ['selling price', 'unit price', 'average price'], 'unitCurrency'),
      ratio('contractPrice', 'Contract price', ['contract price', 'customer price'], 'unitCurrency'),
      ratio('vendorUnitCost', 'Vendor unit cost', ['unit cost', 'vendor unit cost', 'purchase price'], 'unitCurrency'),
      ratio('contractMarginPct', 'Contract margin %', ['contract margin', 'price vs cost'], 'percent'),
    ],
    entityFilters: [
      { field: 'customerName', entityType: 'customer', synonyms: ['customer', 'client', 'account'] },
      { field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['itemSku', 'shippedValue', 'grossMargin', 'grossMarginPct'], sort: [{ field: 'shippedValue', direction: 'desc' }], limit: 20, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'InforShipmentFact' },
  };
}

function buildVendorPurchaseCostsDataset(): CatalogDataset {
  const measure = (key: string, label: string, synonyms: string[], format: 'currency' | 'number'): CatalogField => ({
    key, label, type: format, role: 'measure', synonyms, sensitivity: 'normal', aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum', format, sqlExpression: 'NULL',
  });
  const computed = (key: string, label: string, synonyms: string[], format: 'unitCurrency' | 'percent'): CatalogField => ({
    key, label, type: format === 'percent' ? 'percent' : 'currency', role: 'measure', synonyms, sensitivity: 'normal', aggregations: ['avg'], defaultAggregation: 'avg', format, sqlExpression: 'NULL',
  });
  return {
    id: VENDOR_PURCHASE_COSTS_DATASET_ID,
    label: 'Vendor Purchase Costs',
    description: 'Vendor unit cost history from purchase order lines: the unit cost paid on every PO line by order month, part, and vendor. First and latest unit cost are the costs on the earliest and most recent PO lines in the date range, so their change shows how vendor cost moved over that period. Customer group is each customer group that buys the part (from shipments and the PO\'s customer order), so filtering by a customer group shows the cost history of that group\'s parts.',
    synonyms: ['vendor cost history', 'purchase cost', 'purchase price history', 'po cost', 'purchase orders', 'unit cost trend', 'cost change over time', 'vendor price change', 'cost history'],
    kind: 'table',
    table: 'VendorItemPrice',
    dateField: 'monthDate',
    fields: [
      { key: 'monthDate', label: 'Order month', type: 'date', role: 'date', synonyms: ['month', 'po date', 'order date', 'period', 'date'], sensitivity: 'normal', aggregations: [], sqlExpression: 'NULL' },
      { key: 'itemSku', label: 'Product SKU', type: 'text', role: 'dimension', synonyms: ['product', 'item', 'sku', 'part'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' },
      { key: 'vendorName', label: 'Vendor', type: 'text', role: 'dimension', synonyms: ['vendor', 'supplier'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' },
      { key: 'customerGroup', label: 'Customer group', type: 'text', role: 'dimension', synonyms: ['group', 'customer group', 'customer'], sensitivity: 'normal', aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' },
      measure('orderedQty', 'Quantity ordered', ['quantity', 'units', 'volume', 'purchased quantity'], 'number'),
      measure('purchaseAmount', 'Purchase dollars', ['purchase spend', 'spend', 'po dollars', 'purchases'], 'currency'),
      measure('poLines', 'PO lines', ['orders', 'po count', 'purchase orders'], 'number'),
      computed('avgUnitCost', 'Average unit cost', ['unit cost', 'vendor cost', 'purchase price', 'cost'], 'unitCurrency'),
      computed('firstUnitCost', 'First unit cost', ['starting cost', 'beginning cost', 'earliest cost'], 'unitCurrency'),
      computed('latestUnitCost', 'Latest unit cost', ['current cost', 'ending cost', 'most recent cost'], 'unitCurrency'),
      computed('unitCostChange', 'Unit cost change', ['cost change', 'price change', 'increase'], 'unitCurrency'),
      computed('unitCostChangePct', 'Unit cost change %', ['cost change percent', 'percent change', 'percent increase'], 'percent'),
    ],
    entityFilters: [
      { field: 'customerGroup', entityType: 'customer group', synonyms: ['group', 'customer group', 'customer'] },
      { field: 'vendorName', entityType: 'vendor', synonyms: ['vendor', 'supplier'] },
      { field: 'itemSku', entityType: 'product', synonyms: ['product', 'item', 'sku', 'part'] },
    ],
    defaults: { columns: ['itemSku', 'firstUnitCost', 'latestUnitCost', 'unitCostChange', 'unitCostChangePct'], sort: [{ field: 'purchaseAmount', direction: 'desc' }], limit: 50, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'VendorItemPrice' },
  };
}

function buildHubSpotDataset(params: {
  id: string;
  datasetKey: string;
  label: string;
  description: string;
  flow: boolean;
  dimensions: Array<{ key: string; label: string; synonyms?: string[] }>;
  measures: Array<{ key: string; label: string; type?: 'number' | 'currency'; synonyms?: string[] }>;
}): CatalogDataset {
  return {
    id: params.id,
    label: params.label,
    description: params.description,
    synonyms: ['hubspot', ...params.label.toLowerCase().split(' ')],
    kind: 'table',
    table: 'OperationalRecord',
    dateField: 'recordDate',
    fields: [
      { key: 'recordDate', label: params.flow ? 'Activity date' : 'As of date', type: 'date', role: 'date', synonyms: ['date', 'month', 'period'], sensitivity: 'normal', aggregations: [] },
      ...params.dimensions.map((field) => ({ key: field.key, label: field.label, type: 'text' as const, role: 'dimension' as const, synonyms: field.synonyms || [], sensitivity: 'normal' as const, aggregations: TEXT_AGGREGATIONS, sqlExpression: 'NULL' })),
      ...params.measures.map((field) => ({ key: field.key, label: field.label, type: field.type || 'number', role: 'measure' as const, synonyms: field.synonyms || [], sensitivity: 'normal' as const, aggregations: NUMERIC_AGGREGATIONS, defaultAggregation: 'sum' as const, format: field.type === 'currency' ? 'currency' as const : 'number' as const, sqlExpression: 'NULL' })),
    ],
    entityFilters: [],
    defaults: { columns: ['recordDate', ...params.dimensions.slice(0, 2).map((field) => field.key), ...params.measures.map((field) => field.key)], sort: [{ field: 'recordDate', direction: 'asc' }], limit: 120, maxLimit: 5000 },
    supportsAggregate: true,
    supportsDetail: false,
    listed: true,
    freshness: { kind: 'table_created_at', table: 'OperationalRecord' },
  };
}

const hubSpotDatasets = [
  buildHubSpotDataset({ id: HUBSPOT_DATASET_IDS.deals, datasetKey: 'hubspot.deals', label: 'HubSpot Deals', description: 'Current HubSpot pipeline deals, including stage, owner, status, amount, and deal count.', flow: false, dimensions: [{ key: 'dealName', label: 'Deal', synonyms: ['opportunity'] }, { key: 'pipeline', label: 'Pipeline' }, { key: 'stage', label: 'Stage' }, { key: 'owner', label: 'Owner', synonyms: ['sales rep'] }, { key: 'status', label: 'Status' }, { key: 'isOpen', label: 'Open' }, { key: 'isWon', label: 'Won' }, { key: 'isLost', label: 'Lost' }], measures: [{ key: 'amount', label: 'Deal amount', type: 'currency', synonyms: ['pipeline value'] }, { key: 'dealCount', label: 'Deal count', synonyms: ['deals'] }] }),
  buildHubSpotDataset({ id: HUBSPOT_DATASET_IDS.companies, datasetKey: 'hubspot.companies', label: 'HubSpot Companies', description: 'Current HubSpot company records by industry, type, lifecycle stage, and activity.', flow: false, dimensions: [{ key: 'name', label: 'Company' }, { key: 'industry', label: 'Industry' }, { key: 'type', label: 'Type' }, { key: 'lifecycleStage', label: 'Lifecycle stage' }, { key: 'hasRecentActivity', label: 'Recent activity' }], measures: [{ key: 'companyCount', label: 'Company count', synonyms: ['accounts'] }] }),
  buildHubSpotDataset({ id: HUBSPOT_DATASET_IDS.contacts, datasetKey: 'hubspot.contacts', label: 'HubSpot Contacts', description: 'Current HubSpot contacts without names or contact details, grouped by job title, location, lifecycle stage, and source.', flow: false, dimensions: [{ key: 'jobTitle', label: 'Job title' }, { key: 'state', label: 'State' }, { key: 'country', label: 'Country' }, { key: 'lifecycleStage', label: 'Lifecycle stage' }, { key: 'leadSource', label: 'Lead source' }], measures: [{ key: 'contactCount', label: 'Contact count', synonyms: ['contacts'] }] }),
  buildHubSpotDataset({ id: HUBSPOT_DATASET_IDS.activities, datasetKey: 'hubspot.activities', label: 'HubSpot Sales Activities', description: 'HubSpot sales calls, meetings, and tasks by date, type, status, and owner.', flow: true, dimensions: [{ key: 'activityType', label: 'Activity type', synonyms: ['call', 'meeting', 'task'] }, { key: 'status', label: 'Status' }, { key: 'owner', label: 'Owner', synonyms: ['sales rep'] }], measures: [{ key: 'activityCount', label: 'Activity count', synonyms: ['activities'] }, { key: 'durationMinutes', label: 'Duration minutes', synonyms: ['duration'] }] }),
];

const catalog: CatalogDataset[] = [
  buildFinancialDataset(),
  buildIncomeStatementBenchmarkDataset(),
  buildVendorDutiesTariffsDataset(),
  withCustomerGroup(buildCustomerOrderHistoryDataset()),
  buildCustomerGroupOrderHistoryDataset(),
  buildGlTransactionDataset(),
  buildApTransactionDataset(),
  buildProductMonthlyRevenueDataset(),
  buildProductMonthlyForecastDataset(),
  buildVendorMonthlyForecastDataset(),
  buildVendorItemPricesDataset(),
  buildCustomerContractPricesDataset(),
  buildProductShipmentsDataset(),
  buildPartMarginDataset(),
  buildVendorPurchaseCostsDataset(),
  ...hubSpotDatasets,
  ...reportDatasets.map(toCatalogDataset),
];
const catalogById = new Map(catalog.map((dataset) => [dataset.id, dataset]));

export function getCatalog(): CatalogDataset[] {
  return catalog;
}

export function getCatalogDataset(datasetId: string | null | undefined): CatalogDataset | undefined {
  return catalogById.get(String(datasetId || '').trim());
}

export function getCatalogField(dataset: CatalogDataset, key: string | null | undefined): CatalogField | undefined {
  const normalized = String(key || '').trim();
  return dataset.fields.find((field) => field.key === normalized);
}

/** Catalog metadata safe to show the AI planner: listed datasets, no sensitive fields, no SQL. */
export function getPlannerCatalog(availableDatasetIds?: Set<string>, sourceCatalog: CatalogDataset[] = catalog) {
  return sourceCatalog
    .filter((dataset) => dataset.listed && (!availableDatasetIds || availableDatasetIds.has(dataset.id)))
    .map((dataset) => ({
      id: dataset.id,
      label: dataset.label,
      description: dataset.description,
      synonyms: dataset.synonyms,
      dateField: dataset.dateField,
      supportsAggregate: dataset.supportsAggregate,
      supportsDetail: dataset.supportsDetail,
      entityFields: dataset.entityFilters.map((filter) => ({ field: filter.field, entityType: filter.entityType })),
      fields: dataset.fields
        .filter((field) => field.sensitivity === 'normal')
        .map((field) => ({
          key: field.key,
          label: field.label,
          type: field.type,
          role: field.role,
          synonyms: field.synonyms,
          aggregations: field.aggregations,
        })),
    }));
}
