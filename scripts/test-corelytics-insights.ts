import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// These tests never touch a database. An empty own property keeps dotenv from
// filling the URL in, so any accidental query fails instead of connecting.
process.env.DATABASE_URL = '';
process.env.DIRECT_DATABASE_URL = '';

function parsePrismaModels(schema: string): Map<string, Set<string>> {
  const models = new Map<string, Set<string>>();
  const modelPattern = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  let match: RegExpExecArray | null;
  while ((match = modelPattern.exec(schema))) {
    const fields = new Set<string>();
    match[2].split('\n').forEach((line) => {
      const field = line.trim().match(/^([A-Za-z_]\w*)\s+\S/);
      if (field && !line.trim().startsWith('@@')) fields.add(field[1]);
    });
    models.set(match[1], fields);
  }
  return models;
}

async function main() {
  const { getCatalog, getCatalogDataset, getPlannerCatalog, FINANCIAL_DATASET_ID, CUSTOMER_ORDER_HISTORY_DATASET_ID, CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID } = await import('../lib/corelytics-insights/catalog');
  const { validateSpec } = await import('../lib/corelytics-insights/spec/validate');
  const { resolveRelativeWindow, resolveFixedWindow } = await import('../lib/corelytics-insights/engine/dates');
  const { compileAggregateQuery, compileDetailQuery, compileFilterClauses, containsNeedle, customerGroupSql } = await import('../lib/corelytics-insights/engine/sql');
  const { toLegacyPreviewPayload } = await import('../lib/corelytics-insights/engine/legacy-payload');
  const { convertLegacyConfig } = await import('../lib/corelytics-insights/spec/from-legacy');
  const { resolveDatasetDateRange } = await import('../lib/custom-reports/legacy-preview');
  const { legacyConfigFingerprint, savedInsightSpec } = await import('../lib/corelytics-insights/spec/saved');
  const { checkPlannedSpec, extractPlannedSpec, normalizePlannedSpec } = await import('../lib/corelytics-insights/ai/planner');
  const { monthlyCustomerOrderTrendSpec } = await import('../lib/corelytics-insights/ask');
  const { operationalDatasetToCatalog } = await import('../lib/corelytics-insights/catalog/company');
  const { specToReportConfig, describeSpec } = await import('../lib/corelytics-insights/spec/display');
  const { buildExplainInput, computeFacts, deterministicSummary } = await import('../lib/corelytics-insights/explain/facts');
  const { unverifiedNumbers } = await import('../lib/corelytics-insights/explain/verify');

  const schema = readFileSync(path.join(process.cwd(), 'prisma', 'schema.prisma'), 'utf8');
  const models = parsePrismaModels(schema);

  // Catalog: every table dataset field exists on its Prisma model.
  for (const dataset of getCatalog()) {
    if (dataset.kind !== 'table') continue;
    const model = models.get(dataset.table || '');
    assert.ok(model, `${dataset.id}: model ${dataset.table} not found`);
    assert.ok(model.has('companyId'), `${dataset.id}: ${dataset.table} has no companyId`);
    assert.ok(model.has('createdAt'), `${dataset.id}: ${dataset.table} has no createdAt for freshness`);
    for (const field of dataset.fields) {
      if (field.resolver === 'customerGroup') {
        assert.ok(model.has('customerId') && model.has('customerName'), `${dataset.id}: customer group needs customerId and customerName`);
        continue;
      }
      if (field.sqlExpression) continue;
      assert.ok(model.has(field.key), `${dataset.id}: ${dataset.table}.${field.key} does not exist`);
    }
    const dateField = dataset.fields.find((field) => field.key === dataset.dateField);
    if (dataset.dateField && !dateField?.sqlExpression) assert.ok(model.has(dataset.dateField), `${dataset.id}: date field missing`);
    if (dataset.frequencyField) assert.ok(model.has(dataset.frequencyField), `${dataset.id}: frequency field missing`);
  }
  for (const table of ['MonthlyFinancial', 'DailyFinancialSnapshot']) {
    assert.ok(models.get(table)?.has('createdAt'), `${table} has no createdAt for freshness`);
  }
  for (const table of ['AccountingConnection', 'OperationalSystemConnection']) {
    assert.ok(models.get(table)?.has('lastSyncAt'), `${table} has no lastSyncAt for cache versioning`);
  }

  // Catalog: sensitive fields are flagged and never reach the planner.
  const expectSensitive: Record<string, string[]> = {
    hiring_applicants: ['applicantName', 'email', 'phone'],
    workforce_employee_roster: ['employeeName', 'annualCost', 'monthlyCost'],
    cash_accounts: ['accountNumber'],
  };
  for (const [datasetId, keys] of Object.entries(expectSensitive)) {
    const dataset = getCatalogDataset(datasetId);
    assert.ok(dataset, `${datasetId} missing`);
    for (const key of keys) {
      assert.equal(dataset.fields.find((field) => field.key === key)?.sensitivity, 'sensitive', `${datasetId}.${key} must be sensitive`);
    }
  }
  const planner = getPlannerCatalog();
  const plannerJson = JSON.stringify(planner);
  assert.ok(!plannerJson.includes('sqlExpression'), 'planner catalog must not include SQL');
  assert.ok(!plannerJson.includes('COALESCE'), 'planner catalog must not include SQL');
  for (const [datasetId, keys] of Object.entries(expectSensitive)) {
    const entry = planner.find((dataset) => dataset.id === datasetId);
    for (const key of keys) assert.ok(!entry?.fields.some((field) => field.key === key), `${datasetId}.${key} leaked to planner`);
  }
  assert.ok(!planner.some((dataset) => dataset.id === 'monthly_financials'), 'unlisted dataset offered to planner');
  assert.ok(planner.some((dataset) => dataset.id === FINANCIAL_DATASET_ID));
  assert.deepEqual(
    getPlannerCatalog(new Set(['ar_aging'])).map((dataset) => dataset.id),
    ['ar_aging'],
    'planner catalog respects dataset availability'
  );
  assert.ok(getCatalogDataset('gl_transactions'), 'general-ledger activity is covered');
  assert.ok(getCatalogDataset('ap_transactions'), 'AP event activity is covered');

  // Company-owned dynamic operational datasets are translated to a safe,
  // scoped catalog entry. The generated JSON projections are registry-owned.
  const dynamicCatalog = operationalDatasetToCatalog({
    id: 'ops-dataset-1',
    datasetKey: 'foodready.production',
    label: 'Production',
    description: 'Production output by day.',
    grain: 'flow',
    schema: {
      dimensions: [{ name: 'line', type: 'string' }, { name: 'companyId', type: 'string' }],
      measures: [{ name: 'unitsProduced', type: 'number' }],
      attributes: [{ name: 'shift', type: 'string' }],
    },
  });
  assert.equal(dynamicCatalog?.id, 'operational_foodready_production');
  assert.deepEqual(dynamicCatalog?.scope, { field: 'datasetId', value: 'ops-dataset-1' });
  assert.ok(dynamicCatalog?.fields.some((field) => field.key === 'unitsProduced' && field.role === 'measure'));
  assert.ok(dynamicCatalog?.fields.some((field) => field.key === 'shift' && field.role === 'dimension'));
  assert.ok(!dynamicCatalog?.fields.some((field) => field.key === 'companyId'), 'dynamic schemas cannot expose tenant keys');

  // Date windows match the original Custom Reports behavior.
  const anchors = ['2026-11-30T15:00:00.000Z', '2026-01-01T00:00:00.000Z', '2025-03-31T23:59:59.000Z', '2024-02-29T12:00:00.000Z'];
  const units = ['day', 'week', 'month', 'quarter', 'year'] as const;
  for (const anchor of anchors) {
    for (const unit of units) {
      for (const amount of [1, 2, 3, 6, 12, 13]) {
        const expected = resolveDatasetDateRange({ field: 'x', preset: 'last', amount, unit }, new Date(anchor));
        const actual = resolveRelativeWindow(amount, unit, new Date(anchor));
        assert.equal(actual.start.toISOString(), expected.start.toISOString(), `start ${anchor} ${amount} ${unit}`);
        assert.equal(actual.end.toISOString(), expected.end.toISOString(), `end ${anchor} ${amount} ${unit}`);
      }
    }
  }
  const fixed = resolveFixedWindow('2026-01-01', '2026-03-31');
  assert.equal(fixed.start?.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(fixed.end?.toISOString(), '2026-03-31T23:59:59.999Z');

  // Validation rejects unknown fields, bad aggregations, and missing grouping.
  const baseAggregate = {
    specVersion: 1,
    title: 'AR 90+ by customer',
    dataset: 'customer_open_invoices',
    mode: 'aggregate',
    measures: [{ field: 'days90plus', aggregation: 'sum' }],
    dimensions: ['customerName'],
    visualization: { type: 'bar' },
  };
  assert.equal(validateSpec(baseAggregate).ok, true);
  const unknownField = validateSpec({ ...baseAggregate, measures: [{ field: 'nope', aggregation: 'sum' }] });
  assert.equal(unknownField.ok, false);
  const badAggregation = validateSpec({ ...baseAggregate, measures: [{ field: 'customerName', aggregation: 'sum' }], dimensions: ['status'] });
  assert.equal(badAggregation.ok, false);
  assert.equal(validateSpec({ ...baseAggregate, dimensions: [] }).ok, false);
  assert.equal(validateSpec({ ...baseAggregate, dataset: 'workforce_employee_roster' }).ok, false);
  assert.equal(validateSpec({ ...baseAggregate, measures: [{ field: 'days90plus; DROP TABLE x', aggregation: 'sum' }] }).ok, false);
  assert.equal(validateSpec({ ...baseAggregate, companyId: 'other-company' }).ok, true, 'unknown keys are stripped, not trusted');
  assert.equal(validateSpec({
    specVersion: 1,
    title: 'Cash accounts',
    dataset: 'cash_accounts',
    mode: 'aggregate',
    measures: [{ field: 'accountNumber', aggregation: 'count_distinct' }],
    dimensions: [],
    timeGrain: 'month',
    visualization: { type: 'line' },
    sort: [],
  }).ok, false, 'sensitive fields cannot be queried through Insights');

  // Compiler: company scope comes from context, values are bound parameters.
  const arDataset = getCatalogDataset('customer_open_invoices')!;
  const parsed = validateSpec({
    ...baseAggregate,
    filters: [{ field: 'customerName', operator: 'contains', value: "Acme'; DROP TABLE \"User\"; --" }],
  });
  assert.ok(parsed.ok);
  const sql = compileAggregateQuery(parsed.spec as any, arDataset, {
    companyId: 'company-123',
    window: null,
    windowField: null,
    frequency: 'monthly',
  });
  assert.ok(sql.text.includes('"companyId" = $1'), 'company filter is first and parameterized');
  assert.equal(sql.values[0], 'company-123');
  assert.ok(sql.values.includes("%Acme'; DROP TABLE \"User\"; --%"), 'filter value is a bound parameter');
  assert.ok(!sql.text.includes('DROP TABLE'), 'filter value never appears in SQL text');
  assert.equal(containsNeedle('customerGroup', 'Daikin Group'), 'Daikin', 'a trailing "group" is ignored for customer group filters');
  assert.equal(containsNeedle('customerName', 'Daikin Group'), 'Daikin Group', 'other fields keep the full value');
  const partMarginSpec = validateSpec({
    specVersion: 1,
    title: 'Gross margin by part',
    dataset: 'part_margin',
    mode: 'aggregate',
    filters: [{ field: 'customerGroup', operator: 'contains', value: 'Daikin Group' }],
    measures: [
      { field: 'shippedValue', aggregation: 'sum', chartType: 'bar', axis: 'left' },
      { field: 'grossMargin', aggregation: 'sum', chartType: 'bar', axis: 'left' },
      { field: 'grossMarginPct', aggregation: 'avg', chartType: 'line', axis: 'right' },
    ],
    dimensions: ['itemSku'],
    visualization: { type: 'combo' },
    sort: [{ field: 'shippedValue', direction: 'desc' }],
    limit: 20,
  });
  assert.ok(partMarginSpec.ok, `part margin combo validates: ${partMarginSpec.ok ? '' : partMarginSpec.errors.join('; ')}`);

  // Customer group: every customer table gets the company's group as a query-time field.
  for (const id of ['customer_orders', 'customer_order_history', 'customer_sales', 'customer_open_invoices', 'sales_invoice_headers', 'ar_transactions', 'ar_payments', 'customer_contracts', 'customer_cash_flow']) {
    const field = getCatalogDataset(id)?.fields.find((item) => item.key === 'customerGroup');
    assert.equal(field?.resolver, 'customerGroup', `${id} has a customer group field`);
  }
  const invoiceDataset = getCatalogDataset('customer_open_invoices')!;
  assert.throws(() => compileFilterClauses(invoiceDataset, [{ field: 'customerGroup', operator: 'contains', value: 'Daikin' }]), /must be resolved/);
  const resolvedInvoices = {
    ...invoiceDataset,
    fields: invoiceDataset.fields.map((field) => field.resolver ? { ...field, runtimeSql: customerGroupSql(new Map([['1319905', "Daikin's Group"]])) } : field),
  };
  const groupSql = compileAggregateQuery({
    ...baseAggregate,
    dataset: 'customer_open_invoices',
    filters: [{ field: 'customerGroup', operator: 'contains', value: 'Daikin Group' }],
    measures: [{ field: 'amountDueHome', aggregation: 'sum' }],
    dimensions: ['customerGroup'],
    sort: [],
  } as any, resolvedInvoices, { companyId: 'company-123', window: null, windowField: null, frequency: null });
  assert.ok(!groupSql.text.includes("Daikin's Group"), 'group names are bound parameters');
  assert.ok(groupSql.values.includes(JSON.stringify({ '1319905': "Daikin's Group" })), 'the group map is one bound parameter');
  assert.ok(groupSql.values.includes('%Daikin%'), 'group filters ignore a trailing "group"');

  // Blends: other datasets joined on the chart dimension, plus calculations across them.
  const daikinGroup = { field: 'customerGroup', operator: 'contains', value: 'Daikin Group' };
  const blendedSpec = {
    specVersion: 1,
    title: 'Price vs SGP and vendor cost impact',
    dataset: 'customer_contract_prices',
    mode: 'aggregate',
    filters: [daikinGroup],
    measures: [{ field: 'contractPrice', aggregation: 'avg' }, { field: 'sgpPrice', aggregation: 'avg' }],
    dimensions: ['itemSku'],
    blends: [
      { dataset: 'product_monthly_forecast', joinOn: 'itemSku', filters: [daikinGroup], dateRange: { type: 'fixed', start: '2026-01-01', end: '2026-12-31' }, measures: [{ field: 'forecastQty', aggregation: 'sum' }] },
      { dataset: 'vendor_item_prices', measures: [{ field: 'costChange', aggregation: 'avg' }] },
    ],
    calculations: [
      { key: 'priceVsSgp', label: 'Contract minus SGP', operator: 'subtract', left: 'contractPrice', right: 'sgpPrice', format: 'unitCurrency' },
      { key: 'costImpact', label: 'Cost increase impact', operator: 'multiply', left: 'forecastQty', right: 'costChange', format: 'currency' },
    ],
    visualization: { type: 'table' },
    sort: [{ field: 'costImpact', direction: 'desc' }],
    limit: 20,
  };
  const blended = validateSpec(blendedSpec);
  assert.ok(blended.ok, `blended spec validates: ${blended.ok ? '' : blended.errors.join('; ')}`);
  const blendErrors = (input: Record<string, unknown>) => {
    const validation = validateSpec({ ...blendedSpec, ...input });
    return validation.ok ? [] : validation.errors;
  };
  assert.ok(blendErrors({ blends: [{ dataset: 'vendor_item_prices', measures: [{ field: 'nope', aggregation: 'avg' }] }], calculations: [], sort: [] })
    .some((error) => error.startsWith('blends.0.measures.0.field')), 'blend fields are validated against the blended dataset');
  assert.ok(blendErrors({ blends: [{ dataset: 'product_monthly_forecast', measures: [{ field: 'customerName', aggregation: 'count' }] }], calculations: [], sort: [] }).length === 0, 'blends may count text fields');
  assert.ok(blendErrors({ blends: [{ dataset: 'customer_contract_prices', measures: [{ field: 'contractPrice', aggregation: 'avg' }] }], calculations: [], sort: [] })
    .some((error) => error.includes('already a chart column')), 'blend output keys must be unique');
  assert.ok(blendErrors({ calculations: [{ key: 'x', label: 'X', operator: 'add', left: 'missing', right: 1 }], sort: [] })
    .some((error) => error.startsWith('calculations.0.left')), 'calculations reference chart measures');
  assert.ok(blendErrors({ timeGrain: 'month' }).some((error) => error.startsWith('blends: join on either')), 'blends join on a dimension or a period, not both');
  const ytdSpec = {
    specVersion: 1,
    title: 'YTD SGP vs actual',
    dataset: 'product_monthly_forecast',
    mode: 'aggregate',
    measures: [{ field: 'sgpForecastQty', aggregation: 'sum' }, { field: 'actualQty', aggregation: 'sum' }],
    dimensions: ['itemSku'],
    attributes: ['itemName'],
    calculations: [{ key: 'sgpVsActual', label: 'SGP minus actual', operator: 'subtract', left: 'sgpForecastQty', right: 'actualQty' }],
    visualization: { type: 'table' },
    sort: [{ field: 'sgpVsActual', direction: 'desc' }],
  };
  const ytd = validateSpec(ytdSpec);
  assert.ok(ytd.ok, `item name attribute with a calculation validates: ${ytd.ok ? '' : ytd.errors.join('; ')}`);
  assert.equal(validateSpec({ ...ytdSpec, dimensions: ['customerName'] }).ok, false, 'item names need a product SKU dimension');
  assert.equal(validateSpec({ ...ytdSpec, sort: [{ field: 'itemName', direction: 'asc' }] }).ok, false, 'looked-up item names cannot be sorted');
  assert.ok(blendErrors({ blends: [{ dataset: 'nope', measures: [{ field: 'x', aggregation: 'sum' }] }], calculations: [], sort: [] })
    .some((error) => error.includes('unknown dataset')), 'blend datasets must exist');
  assert.ok(sql.text.includes('FROM "AROpenInvoiceSnapshot"'));
  assert.ok(sql.text.includes('SUM("days90plus")::double precision AS "days90plus"'));
  assert.ok(sql.text.includes('ORDER BY "days90plus" DESC'));
  assert.ok(sql.values.includes(10), 'dimension charts default to top 10');
  const dynamicSpec = validateSpec({
    specVersion: 1,
    title: 'Production by day',
    dataset: 'operational_foodready_production',
    mode: 'aggregate',
    measures: [{ field: 'unitsProduced', aggregation: 'sum' }],
    dimensions: [],
    timeGrain: 'day',
    visualization: { type: 'line' },
    sort: [],
  }, [...getCatalog(), dynamicCatalog!]);
  assert.ok(dynamicSpec.ok);
  const dynamicSql = compileAggregateQuery(dynamicSpec.spec as any, dynamicCatalog!, {
    companyId: 'company-123',
    window: null,
    windowField: null,
    frequency: null,
  });
  assert.ok(dynamicSql.text.includes('"companyId" = $'), 'dynamic datasets retain the company boundary');
  assert.ok(dynamicSql.text.includes('"datasetId" = $'), 'dynamic datasets retain their owned dataset boundary');
  assert.ok(dynamicSql.values.includes('company-123'));
  assert.ok(dynamicSql.values.includes('ops-dataset-1'));

  const productDataset = getCatalogDataset('product_unit_economics')!;
  const detail = validateSpec({
    specVersion: 1,
    title: 'Unit economics',
    dataset: 'product_unit_economics',
    mode: 'detail',
    columns: ['itemName', 'unitPrice'],
    limit: 9999,
    visualization: { type: 'table' },
  });
  assert.equal(detail.ok, false, 'detail limit above 500 is rejected');
  const detailOk = validateSpec({
    specVersion: 1,
    title: 'Unit economics',
    dataset: 'product_unit_economics',
    mode: 'detail',
    columns: ['itemName', 'unitPrice'],
    visualization: { type: 'table' },
  });
  assert.ok(detailOk.ok);
  const detailSql = compileDetailQuery(detailOk.spec as any, productDataset, {
    companyId: 'company-123',
    window: { start: new Date('2026-01-01T00:00:00.000Z'), end: new Date('2026-06-30T23:59:59.999Z') },
    windowField: productDataset.fields.find((field) => field.key === 'snapshotDate')!,
    frequency: null,
  });
  assert.ok(detailSql.text.includes('(COALESCE("revenue", 0) / NULLIF(COALESCE("quantitySold", 0), 0)) AS "unitPrice"'), 'registry SQL expressions are used');
  assert.ok(detailSql.text.includes('"snapshotDate" >= $2'));
  assert.ok(detailSql.values.includes(250), 'detail uses the dataset default limit');
  assert.ok(!detailSql.text.includes('MAX("snapshotDate")'), 'a date range keeps snapshot history');

  // Snapshot tables count each record once.
  const ordersDataset = getCatalogDataset('customer_orders')!;
  assert.deepEqual(ordersDataset.snapshot, { field: 'snapshotDate', latest: 'per_key', keys: ['orderId', 'lineId', 'customerName'] });
  const ordersDetail = validateSpec({
    specVersion: 1,
    title: 'Orders',
    dataset: 'customer_orders',
    mode: 'detail',
    columns: ['orderId', 'orderDate', 'contractValue'],
    sort: [{ field: 'orderDate', direction: 'asc' }],
    visualization: { type: 'table' },
  });
  assert.ok(ordersDetail.ok);
  const ordersSql = compileDetailQuery(ordersDetail.spec as any, ordersDataset, {
    companyId: 'company-123',
    window: null,
    windowField: null,
    frequency: 'daily',
  });
  assert.ok(ordersSql.text.includes('DISTINCT ON ("orderId", "lineId", "customerName")'), 'order lines keep the newest snapshot of each line');
  assert.ok(ordersSql.text.includes('ORDER BY "orderDate" ASC, "orderId" ASC, "contractValue" ASC'), 'detail rows have a stable order');
  const ordersAggregate = validateSpec({
    specVersion: 1,
    title: 'Order value by month',
    dataset: 'customer_orders',
    mode: 'aggregate',
    measures: [{ field: 'contractValue', aggregation: 'sum' }],
    timeGrain: 'month',
    visualization: { type: 'bar' },
  });
  assert.ok(ordersAggregate.ok);
  assert.ok(compileAggregateQuery(ordersAggregate.spec as any, ordersDataset, {
    companyId: 'company-123',
    window: null,
    windowField: null,
    frequency: 'daily',
  }).text.includes('DISTINCT ON'), 'order line totals are not multiplied by snapshot count');

  // Historical order trends use completed lines instead of the current open-order snapshot.
  const orderHistoryDataset = getCatalogDataset(CUSTOMER_ORDER_HISTORY_DATASET_ID)!;
  assert.equal(orderHistoryDataset.table, 'CustomerOrderLineFilled');
  assert.equal(orderHistoryDataset.dateField, 'orderDate');
  assert.equal(orderHistoryDataset.snapshot, undefined);
  const orderHistoryTrend = validateSpec({
    specVersion: 1,
    title: 'Monthly Orders – Daikin Group (24 Months)',
    dataset: CUSTOMER_ORDER_HISTORY_DATASET_ID,
    mode: 'aggregate',
    filters: [{ field: 'customerName', operator: 'contains', value: 'Daikin Group' }],
    measures: [
      { field: 'contractValue', aggregation: 'sum', axis: 'left' },
      { field: 'orderId', aggregation: 'count_distinct', axis: 'right' },
    ],
    dimensions: [],
    timeGrain: 'month',
    dateRange: { type: 'relative', amount: 24, unit: 'month', anchor: 'latest_data' },
    visualization: { type: 'bar' },
    sort: [],
    limit: 24,
  });
  assert.ok(orderHistoryTrend.ok);
  const orderHistorySql = compileAggregateQuery(orderHistoryTrend.spec as any, orderHistoryDataset, {
    companyId: 'company-123',
    window: { start: new Date('2024-01-01T00:00:00.000Z'), end: new Date('2026-01-31T23:59:59.999Z') },
    windowField: orderHistoryDataset.fields.find((field) => field.key === 'orderDate')!,
    frequency: null,
  });
  assert.ok(orderHistorySql.text.includes('COUNT(DISTINCT "orderId")'), 'order history counts unique order IDs');
  assert.ok(!orderHistorySql.text.includes('DISTINCT ON'), 'order history is not collapsed as a snapshot');
  const daikinOrderTrend = monthlyCustomerOrderTrendSpec(
    'Monthly order value and number of distinct orders for Daikin Group over the last 24 months.',
    null,
  );
  assert.equal(daikinOrderTrend?.dataset, CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID);
  assert.equal(daikinOrderTrend?.visualization.type, 'bar');
  assert.deepEqual(daikinOrderTrend?.measures.map((measure) => [measure.field, measure.aggregation]), [
    ['contractValue', 'sum'],
    ['orderId', 'count_distinct'],
  ]);
  const daikinOrderCountTrend = monthlyCustomerOrderTrendSpec(
    'Monthly count of distinct customer orders placed by Daikin Group over the last 12 months.',
    null,
  );
  assert.equal(daikinOrderCountTrend?.dataset, CUSTOMER_GROUP_ORDER_HISTORY_DATASET_ID);
  assert.deepEqual(daikinOrderCountTrend?.filters, [{ field: 'customerGroup', operator: 'contains', value: 'Daikin Group' }]);
  assert.deepEqual(daikinOrderCountTrend?.measures.map((measure) => [measure.field, measure.aggregation]), [
    ['orderId', 'count_distinct'],
  ]);

  const inventoryDataset = getCatalogDataset('inventory')!;
  assert.equal(inventoryDataset.snapshot?.latest, 'latest_date');
  const inventoryDetail = validateSpec({
    specVersion: 1,
    title: 'Inventory',
    dataset: 'inventory',
    mode: 'detail',
    columns: [inventoryDataset.defaults.columns[0]],
    visualization: { type: 'table' },
  });
  assert.ok(inventoryDetail.ok);
  const inventorySql = compileDetailQuery(inventoryDetail.spec as any, inventoryDataset, {
    companyId: 'company-123',
    window: null,
    windowField: null,
    frequency: 'monthly',
  });
  assert.ok(inventorySql.text.includes('"snapshotDate" = (SELECT MAX("snapshotDate") FROM "InventorySnapshot" WHERE "companyId" = $'), 'detail without a date range shows the latest snapshot');
  assert.ok(getCatalogDataset('ar_transactions')!.snapshot === undefined, 'fact tables are not snapshot-deduplicated');
  assert.ok(getCatalogDataset('customer_sales')!.snapshot === undefined, 'per-period sales snapshots are not repeats');
  assert.ok(getCatalogDataset('products')!.snapshot === undefined, 'per-period product snapshots are not repeats');
  assert.ok(!detailSql.text.includes('DISTINCT ON'));

  const numericFilter = compileFilterClauses(arDataset, [{ field: 'amountDueHome', operator: 'gte', value: 1000 }]);
  assert.ok(numericFilter[0].text.includes('>= $1::double precision'));
  const dateFilter = compileFilterClauses(arDataset, [{ field: 'dueDate', operator: 'lte', value: '2026-01-31' }]);
  assert.ok(dateFilter[0].text.includes('<= $1::timestamp'));
  const anyFilter = compileFilterClauses(productDataset, [{ field: 'sku', fields: ['sku', 'itemName'], operator: 'contains_any', value: 'BOLT' }]);
  assert.ok(anyFilter[0].text.includes(' OR '));
  assert.equal(anyFilter[0].values.length, 2);

  // Conversion of saved Custom Reports configs.
  const dimensionConfig = convertLegacyConfig({
    title: 'Top customers by revenue',
    chartType: 'bar',
    dataset: 'customer_sales',
    dimension: 'customerName',
    series: [{ field: 'revenue', label: 'Revenue', aggregation: 'sum', format: 'currency' }],
    dateRange: { field: 'snapshotDate', preset: 'last', amount: 6, unit: 'month' },
    limit: 5,
  }, null);
  assert.equal(dimensionConfig.status, 'converted');
  if (dimensionConfig.status === 'converted') {
    assert.equal(dimensionConfig.spec.mode, 'aggregate');
    assert.deepEqual((dimensionConfig.spec as any).dimensions, ['customerName']);
    assert.equal((dimensionConfig.spec as any).limit, 5);
    assert.deepEqual(dimensionConfig.spec.dateRange, { type: 'relative', field: 'snapshotDate', amount: 6, unit: 'month', anchor: 'latest_data' });
  }

  const tableConfig = convertLegacyConfig({
    title: 'Open invoices for Acme',
    chartType: 'table',
    dataset: 'customer_open_invoices',
    columns: [{ key: 'customerName' }, { key: 'invoiceNo' }, { key: 'amountDueHome' }],
    filters: [{ field: 'customerName', operator: 'contains', value: 'Acme', entityType: 'customer' }],
  }, null);
  assert.equal(tableConfig.status, 'converted');
  if (tableConfig.status === 'converted') {
    assert.equal(tableConfig.spec.mode, 'detail');
    assert.deepEqual((tableConfig.spec as any).columns, ['customerName', 'invoiceNo', 'amountDueHome']);
    assert.deepEqual(tableConfig.spec.filters, [{ field: 'customerName', operator: 'contains', value: 'Acme' }]);
  }

  const promptInferredRange = convertLegacyConfig({
    title: 'Cash balances',
    sourcePrompt: 'cash balances for the last 3 months',
    chartType: 'line',
    dataset: 'cash_accounts',
    series: [{ field: 'cashBalance', aggregation: 'sum' }],
  }, null);
  assert.equal(promptInferredRange.status, 'converted');
  if (promptInferredRange.status === 'converted') {
    assert.equal((promptInferredRange.spec as any).timeGrain, 'month');
    assert.deepEqual(promptInferredRange.spec.dateRange, { type: 'relative', field: 'snapshotDate', amount: 3, unit: 'month', anchor: 'latest_data' }, 'prompt-inferred range is frozen');
  }

  const financialConfig = convertLegacyConfig({
    title: 'Revenue and EBITDA',
    chartType: 'combo',
    dataSource: 'monthlyFinancial',
    series: [
      { field: 'revenue', label: 'Revenue', chartType: 'bar', axis: 'left', format: 'currency' },
      { field: 'ebitdaMarginPct', label: 'EBITDA Margin', chartType: 'line', axis: 'right', format: 'percent' },
    ],
    dateRange: { field: 'monthDate', startDate: '2025-12-01', endDate: '2026-11-30' },
  }, null);
  assert.equal(financialConfig.status, 'converted');
  if (financialConfig.status === 'converted') {
    assert.equal(financialConfig.spec.dataset, FINANCIAL_DATASET_ID);
    assert.deepEqual(financialConfig.spec.dateRange, { type: 'fixed', start: '2025-12-01', end: '2026-11-30' });
    assert.equal((financialConfig.spec as any).measures[1].axis, 'right');
  }

  const operationalConfig = convertLegacyConfig({
    title: 'Job cost',
    chartType: 'line',
    series: [{ field: 'op.job-cost-control.actual' }],
  }, 'construction');
  assert.equal(operationalConfig.status, 'needs_review');

  const workforceChart = convertLegacyConfig({
    title: 'Headcount by department',
    chartType: 'bar',
    dataset: 'workforce_departments',
    dimension: 'department',
    series: [{ field: 'employeeCount' }],
  }, null);
  assert.equal(workforceChart.status, 'needs_review', 'grouped charts on BambooHR datasets errored before and are flagged');

  // Legacy payload shape for a dimension chart.
  if (dimensionConfig.status === 'converted') {
    const salesDataset = getCatalogDataset('customer_sales')!;
    const payload: any = toLegacyPreviewPayload(dimensionConfig.spec, salesDataset, {
      columns: [
        { key: 'customerName', label: 'Customer', role: 'dimension', type: 'text' },
        { key: 'revenue', label: 'Revenue', role: 'measure', type: 'currency', format: 'currency' },
      ],
      rows: [{ customerName: 'Acme', revenue: 1200 }, { customerName: 'Beta', revenue: null }],
      meta: {
        datasetId: 'customer_sales',
        mode: 'aggregate',
        resolvedDateRange: null,
        snapshotFrequency: 'monthly',
        rowCount: 2,
        dataAsOf: null,
        warnings: [],
      },
    });
    assert.deepEqual(payload.rows[0], { name: 'Acme', dimension: 'Acme', value: 1200, values: { revenue: 1200 } });
    assert.equal(payload.rows[1].value, 0, 'null measures render as 0 like the original preview');
    assert.deepEqual(payload.tableColumns, [
      { key: 'name', label: 'Customer', type: 'text' },
      { key: 'revenue', label: 'Revenue', type: 'metric', format: 'currency' },
    ]);
    assert.deepEqual(payload.fields, ['revenue']);
    assert.equal(payload.dataset.limit, 5);
  }

  // Saved specs are used only while the report config is unchanged since conversion.
  const savedConfig: Record<string, any> = { title: 'Orders', chartType: 'table', dataset: 'customer_orders', columns: ['orderId'], filters: [] };
  const savedSpec = ordersDetail.ok ? ordersDetail.spec : null;
  const withSpec = { ...savedConfig, insightSpec: savedSpec, insightSpecSource: legacyConfigFingerprint(savedConfig) };
  assert.ok(savedInsightSpec(withSpec), 'unchanged config uses its saved spec');
  assert.ok(savedInsightSpec({ ...withSpec, title: 'Renamed', description: 'New text' }), 'renaming keeps the saved spec');
  assert.equal(savedInsightSpec({ ...withSpec, columns: ['orderId', 'orderDate'] }), null, 'editing the report falls back to legacy');
  assert.ok(
    savedInsightSpec({ ...withSpec, generatedBy: 'corelytics-insights', columns: ['orderId', 'orderDate'] }),
    'Insights-authored reports keep their canonical spec when compatibility fields change'
  );
  assert.equal(savedInsightSpec({ ...withSpec, insightSpecSource: undefined }), null, 'specs without a source fingerprint are ignored');
  assert.equal(savedInsightSpec({ ...withSpec, insightSpec: { dataset: 'nope' } }), null, 'invalid saved specs are ignored');
  assert.equal(
    legacyConfigFingerprint({ b: 1, a: { d: 2, c: 3 } }),
    legacyConfigFingerprint({ a: { c: 3, d: 2 }, b: 1 }),
    'fingerprint does not depend on key order'
  );

  // Ask: planned specs are checked against what the company has and what the page can draw.
  const arAvailable = new Set(['customer_open_invoices', 'customer_orders', 'cash_accounts']);
  const arSpec = validateSpec(baseAggregate);
  assert.ok(arSpec.ok);
  assert.deepEqual(checkPlannedSpec(arSpec.spec, arDataset, arAvailable), []);
  assert.ok(checkPlannedSpec(arSpec.spec, arDataset, new Set()).some((error) => error.startsWith('dataset:')), 'datasets without data are refused');
  assert.deepEqual(
    checkPlannedSpec({ ...arSpec.spec, timeGrain: 'month' } as any, arDataset, arAvailable),
    [],
    'an entity dimension plus a time grain supports top-N entity trends'
  );
  assert.ok(
    checkPlannedSpec({ ...arSpec.spec, visualization: { type: 'line' } } as any, arDataset, arAvailable).some((error) => error.includes('timeGrain')),
    'line charts need a time grain'
  );
  assert.ok(ordersDetail.ok);
  assert.ok(
    checkPlannedSpec({ ...ordersDetail.spec, visualization: { type: 'bar' } } as any, ordersDataset, arAvailable).length > 0,
    'detail specs must be tables'
  );
  const cashDataset = getCatalogDataset('cash_accounts')!;
  assert.ok(
    checkPlannedSpec({ ...ordersDetail.spec, dataset: 'cash_accounts', columns: ['accountNumber'], sort: [] } as any, cashDataset, arAvailable)
      .some((error) => error.startsWith('accountNumber')),
    'sensitive fields are refused'
  );

  // Point-in-time totals use the latest snapshot; trends use the last snapshot in each period.
  const arContext = { companyId: 'company-123', window: null, windowField: null, frequency: 'daily' };
  assert.ok(compileAggregateQuery(arSpec.spec as any, arDataset, arContext).text.includes('SELECT MAX('), 'rankings on open invoices use the latest snapshot');
  const arTrend = validateSpec({ ...baseAggregate, dimensions: [], timeGrain: 'month', visualization: { type: 'line' } });
  assert.ok(arTrend.ok);
  const arTrendSql = compileAggregateQuery(arTrend.spec as any, arDataset, arContext).text;
  assert.ok(arTrendSql.includes('SELECT MAX(') && arTrendSql.includes('GROUP BY date_trunc('), 'trends read one snapshot per period');
  const arRangeTotal = validateSpec({ ...baseAggregate, dateRange: { type: 'fixed', start: '2026-01-01', end: '2026-03-31' } });
  assert.ok(arRangeTotal.ok);
  assert.ok(
    compileAggregateQuery(arRangeTotal.spec as any, arDataset, { ...arContext, window: resolveFixedWindow('2026-01-01', '2026-03-31') }).text.includes('SELECT MAX('),
    'totals over a date range read the last snapshot in the range'
  );
  const arDetail = validateSpec({ ...ordersDetail.spec, dataset: 'customer_open_invoices', columns: ['customerName'], sort: [] });
  if (arDetail.ok) {
    assert.ok(
      !compileDetailQuery(arDetail.spec as any, arDataset, { ...arContext, window: resolveFixedWindow('2026-01-01', '2026-03-31') }).text.includes('SELECT MAX('),
      'detail tables over a date range keep every snapshot'
    );
  }

  // Ask: loose planner replies are normalized before validation.
  assert.deepEqual(
    normalizePlannedSpec(extractPlannedSpec({ status: 'ok', summary: 's', datasetId: 'x', sort: [{ field: 'a', order: 'DESC' }] })),
    { dataset: 'x', sort: [{ field: 'a', direction: 'desc' }] }
  );
  assert.equal(extractPlannedSpec({ status: 'ok', summary: 'no spec' }), null);
  assert.equal(
    normalizePlannedSpec({ dataset: FINANCIAL_DATASET_ID, mode: 'aggregate', dimensions: [], visualization: { type: 'line' } }).timeGrain,
    'month',
    'financial trends without a grain default to monthly'
  );
  assert.deepEqual(
    normalizePlannedSpec({ dataset: FINANCIAL_DATASET_ID, mode: 'aggregate', timeGrain: 'month', sort: [{ field: 'monthDate', direction: 'desc' }] }).sort,
    [],
    'trends keep chronological order'
  );
  assert.equal(
    normalizePlannedSpec({ dataset: 'customer_sales', mode: 'aggregate', dimensions: ['customerName'], visualization: { type: 'bar' } }).timeGrain,
    undefined,
    'rankings stay ungrouped by time'
  );

  // Ask: saved configs carry a spec the preview route will trust.
  const askConfig = specToReportConfig(arSpec.spec, arDataset, 'Who owes us 90+ days?');
  assert.deepEqual(savedInsightSpec(askConfig), arSpec.spec, 'saved Ask reports preview through the engine');
  assert.ok(savedInsightSpec({ ...askConfig, title: 'Renamed' }), 'renaming an Ask report keeps the engine');
  assert.equal(askConfig.dataset, 'customer_open_invoices');
  assert.equal(askConfig.dataSource, 'operational');

  // Ask: show-your-work dates are calendar dates, never shifted a day by time zones.
  const work = describeSpec(arSpec.spec, arDataset, {
    columns: [],
    rows: [],
    meta: {
      datasetId: 'customer_open_invoices',
      mode: 'aggregate',
      resolvedDateRange: { start: '2026-01-01', end: '2026-03-31' },
      snapshotFrequency: 'daily',
      rowCount: 0,
      dataAsOf: null,
      warnings: [],
    },
  });
  assert.equal(work.dateRange, 'Jan 1, 2026 – Mar 31, 2026');
  assert.equal(work.groupedBy, arDataset.fields.find((field) => field.key === 'customerName')?.label);

  // Explain: facts are computed from the chart payload and formatted for verification.
  const trendFacts = computeFacts({
    kind: 'trend',
    measures: [
      { key: 'revenue', label: 'Revenue', format: 'currency' },
      { key: 'grossMargin', label: 'Gross Margin', format: 'percent' },
    ],
    periods: [
      { label: 'Jan 26', values: { revenue: 100000, grossMargin: 0.3 } },
      { label: 'Feb 26', values: { revenue: 150000, grossMargin: 0.32 } },
      { label: 'Mar 26', values: { revenue: 120000, grossMargin: 0.35 } },
    ],
  }, 'USD');
  assert.ok(trendFacts.includes('Total Revenue across these periods was $370,000.'), 'trend total');
  assert.ok(trendFacts.includes('Revenue in Mar 26 was down 20.0% from $150,000 in Feb 26.'), 'period-over-period change');
  assert.ok(trendFacts.includes('Gross Margin averaged 32.3% across these periods.'), 'percent measures average instead of sum');
  assert.ok(trendFacts.some((fact) => fact.includes('up 5.0 percentage points')), 'percent changes are in points');

  const emptyTailFacts = computeFacts({
    kind: 'trend',
    measures: [{ key: 'revenue', label: 'Revenue', format: 'currency' }],
    periods: [
      { label: 'Jan 26', values: { revenue: 100000 } },
      { label: 'Feb 26', values: { revenue: 110000 } },
      { label: 'Mar 26', values: { revenue: 0 } },
    ],
  }, 'USD');
  assert.ok(emptyTailFacts.includes('Mar 26 shows no amounts yet.'), 'empty trailing periods are called out');
  assert.ok(emptyTailFacts.includes('Revenue in Feb 26 was up 10.0% from $100,000 in Jan 26.'), 'changes compare the last periods with data');
  assert.ok(!emptyTailFacts.some((fact) => fact.includes('100.0%')), 'no false collapse to zero');

  const rankingFacts = computeFacts({
    kind: 'ranking',
    measures: [{ key: 'amountDueHome', label: 'Amount Due', format: 'currency' }],
    dimensionLabel: 'Customer',
    items: [
      { label: 'Acme', values: { amountDueHome: 50000 } },
      { label: 'Beta', values: { amountDueHome: 30000 } },
      { label: 'Gamma', values: { amountDueHome: 15000 } },
      { label: 'Delta', values: { amountDueHome: 5000 } },
    ],
    limitReached: true,
  }, 'USD');
  assert.ok(rankingFacts.includes('The chart ranks the 4 customer values shown.'), 'limited rankings say they are partial');
  assert.ok(rankingFacts.includes('Acme had the highest Amount Due at $50,000, 50.0% of that total.'), 'top share');
  assert.ok(rankingFacts.includes('The top 3 together were $95,000, 95.0% of the total shown.'), 'top 3 share');
  assert.equal(deterministicSummary(rankingFacts), rankingFacts.slice(0, 4).join(' '));

  const detailFacts = computeFacts({
    kind: 'detail',
    measures: [{ key: 'contractValue', label: 'Contract Value', format: 'currency' }],
    labelColumn: 'Order',
    rows: [{ label: 'SO-1', values: { contractValue: 2000 } }, { label: 'SO-2', values: { contractValue: 8000 } }],
    limitReached: false,
  }, 'USD');
  assert.deepEqual(detailFacts, [
    'The table has 2 rows.',
    'Contract Value totals $10,000 across the rows shown.',
    'The largest Contract Value is $8,000 (Order: SO-2).',
  ]);

  // Explain: facts read the presented chart payload, not raw engine rows.
  const rankingInput = buildExplainInput(arSpec.spec, {
    columns: [
      { key: 'customerName', label: 'Customer', role: 'dimension', type: 'text' },
      { key: 'days90plus', label: '90+ Days', role: 'measure', type: 'currency', format: 'currency' },
    ],
    rows: [{ customerName: 'Acme', days90plus: 100 }],
    meta: { datasetId: 'customer_open_invoices', mode: 'aggregate', resolvedDateRange: null, snapshotFrequency: null, rowCount: 1, dataAsOf: null, warnings: [] },
  }, { tableRows: [{ name: 'Acme', values: { days90plus: 92 } }] }, false);
  assert.equal(rankingInput?.kind, 'ranking');
  assert.equal(rankingInput?.kind === 'ranking' ? rankingInput.items[0].values.days90plus : null, 92, 'converted payload values win');

  // Explain: every number in the AI text must restate or round a fact.
  const factList = ['Total Revenue across these periods was $1,923,456.', 'Revenue in Mar 26 was up 8.3% from $150,000 in Feb 26.'];
  assert.deepEqual(unverifiedNumbers('Revenue totaled $1.9M, up 8% in March 2026.', factList), [], 'rounding and years are allowed');
  assert.deepEqual(unverifiedNumbers('Revenue totaled $1,923,456 across 3 months.', factList), [], 'exact copies and small counts are allowed');
  assert.deepEqual(unverifiedNumbers('Revenue totaled $2.4M, up 12%.', factList), ['$2.4M', '12%'], 'invented numbers are caught');
  assert.deepEqual(unverifiedNumbers('Revenue was $150 thousand in February.', factList), [], 'word suffixes parse');
  assert.deepEqual(unverifiedNumbers('Margin rose 8.3 points.', factList).length, 0, 'points compare as percentages');

  // Explain: storing an explanation keeps the report on its saved spec.
  assert.ok(
    savedInsightSpec({ ...askConfig, insightExplanation: { text: 'x', source: 'ai', generatedAt: '2026-11-30T00:00:00.000Z', dataAsOf: null } }),
    'explanations do not change the spec fingerprint'
  );

  // Benchmarks: trailing-12-month company values against the industry table, with size fallback.
  const { buildBenchmarkComparisons, industryLinesForBand, monthlyValuesByMonth, sizeBandForTotalAssets, trailingSummary } = await import('../lib/benchmarks/company-benchmarks');
  const { benchmarkReportFields } = await import('../lib/benchmarks/insights-fields');
  const benchMonths = Array.from({ length: 12 }, (_, index) => ({
    monthDate: new Date(Date.UTC(2026, index, 1)),
    revenue: 100,
    cogsTotal: 60,
    expense: 25,
    payroll: 10,
    ar: 200,
    totalAssets: 1000,
    totalEquity: 400,
  }));
  const benchRows = monthlyValuesByMonth(benchMonths);
  const fullYear = trailingSummary('2026-12', benchRows);
  const halfYear = trailingSummary('2026-06', benchRows);
  assert.equal(fullYear?.monthCount, 12);
  assert.equal(halfYear?.monthCount, 6);
  assert.equal(halfYear?.income.revenue, 1200, 'partial years are annualized');
  assert.equal(trailingSummary('2027-01', benchRows), null, 'months without data have no values');
  const benchTable = {
    industryId: '23821',
    industryName: 'Electrical Contractors',
    sizeBand: '1m-5m',
    rows: [
      { metricName: 'Gross Profit', assetSizeCategory: '1m-5m', fiveYearValue: 35 },
      { metricName: 'Salaries\u00a0and wages', assetSizeCategory: 'All Asset Sizes', fiveYearValue: 12 },
      { metricName: "Days' Receivables", assetSizeCategory: '1m-5m', fiveYearValue: 45 },
      { metricName: 'Repairs', assetSizeCategory: '1m-5m', fiveYearValue: 1.2 },
    ],
  };
  const comparisons = new Map(buildBenchmarkComparisons(benchTable, fullYear).map((row) => [row.key, row]));
  assert.equal(comparisons.get('grossProfit')?.company, 40);
  assert.equal(comparisons.get('grossProfit')?.industry, 35);
  assert.equal(comparisons.get('grossProfit')?.difference, 5);
  assert.equal(comparisons.get('salaries')?.company, 10);
  assert.equal(comparisons.get('salaries')?.industry, 12);
  assert.equal(comparisons.get('salaries')?.industryUsedAllSizes, true, 'missing band values fall back to all asset sizes');
  assert.equal(Math.round(comparisons.get('daysReceivables')?.company ?? 0), 61, 'days use annual revenue, not one month');
  assert.equal(comparisons.get('receivables')?.company, 20, 'balance lines are % of total assets');
  assert.equal(comparisons.get('rent')?.industry, null);
  assert.deepEqual(industryLinesForBand(benchTable).map((line) => line.metricName), ["Days' Receivables", 'Gross Profit', 'Repairs', 'Salaries and wages'], 'every table line is listed');
  assert.equal(sizeBandForTotalAssets(3_000_000), '1m-5m');
  assert.equal(sizeBandForTotalAssets(0), '1m-5m', 'no total assets uses the Benchmarks page default');

  // Benchmarks in Insights: company and industry fields on the financial dataset.
  const financialDataset = getCatalogDataset(FINANCIAL_DATASET_ID)!;
  for (const item of benchmarkReportFields) {
    const field = financialDataset.fields.find((candidate) => candidate.key === item.field);
    assert.ok(field, `${item.field} is in the financial dataset`);
    assert.equal(field.periodBehavior, 'ratio', `${item.field} is not summed across periods`);
  }
  assert.ok(benchmarkReportFields.some((item) => item.field === 'bench_salaries_industry'));
  const benchSpec = validateSpec({
    specVersion: 1,
    title: 'Salaries vs industry',
    dataset: FINANCIAL_DATASET_ID,
    mode: 'aggregate',
    measures: [
      { field: 'bench_salaries', aggregation: 'sum' },
      { field: 'bench_salaries_industry', aggregation: 'sum' },
    ],
    dimensions: [],
    timeGrain: 'month',
    visualization: { type: 'multi_line' },
  });
  assert.ok(benchSpec.ok, `benchmark fields validate: ${benchSpec.ok ? '' : benchSpec.errors.join('; ')}`);
  const { buildColumns } = await import('../lib/corelytics-insights/engine/run');
  const { PERIOD_KEY } = await import('../lib/corelytics-insights/engine/sql');
  const benchPayload = toLegacyPreviewPayload(benchSpec.spec, financialDataset, {
    columns: buildColumns(benchSpec.spec, financialDataset),
    rows: [{ [PERIOD_KEY]: '2026-12-01T00:00:00.000Z', 'bench_salaries': 0.1, 'bench_salaries_industry': 0.12 }],
    meta: { datasetId: FINANCIAL_DATASET_ID, mode: 'aggregate', resolvedDateRange: null, snapshotFrequency: null, rowCount: 1, dataAsOf: null, warnings: [] },
  } as any) as any;
  assert.deepEqual(benchPayload.fieldCatalog.map((item: any) => item.format), ['percent', 'percent'], 'benchmark fields carry their labels and formats');

  console.log('Corelytics Insights tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
