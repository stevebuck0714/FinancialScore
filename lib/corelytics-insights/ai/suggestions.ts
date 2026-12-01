const SUGGESTIONS_BY_DATASET: Array<{ datasetId: string; question: string }> = [
  { datasetId: 'financial_metrics', question: 'Revenue and gross profit by month for the last 12 months' },
  { datasetId: 'financial_metrics', question: 'EBITDA margin trend over the last 24 months' },
  { datasetId: 'financial_metrics', question: 'Gross profit % of revenue vs industry for the last 12 months' },
  { datasetId: 'customer_sales', question: 'Top 10 customers by revenue' },
  { datasetId: 'customer_open_invoices', question: 'Open receivables by customer, top 10' },
  { datasetId: 'ap_open_bills', question: 'Open bills by vendor, top 10' },
  { datasetId: 'products', question: 'Top 10 products by revenue' },
  { datasetId: 'inventory', question: 'Inventory value by item, top 10' },
  { datasetId: 'cash_accounts', question: 'Cash balance by account' },
  { datasetId: 'workforce_departments', question: 'Employees by department' },
];

const MAX_SUGGESTIONS = 5;

/** Starter questions for the datasets this company has data in. */
export function suggestedQuestions(availableDatasetIds: Set<string>): string[] {
  return SUGGESTIONS_BY_DATASET
    .filter((item) => availableDatasetIds.has(item.datasetId))
    .map((item) => item.question)
    .slice(0, MAX_SUGGESTIONS);
}
