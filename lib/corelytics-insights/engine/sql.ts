import { Prisma } from '@prisma/client';
import { getCatalogField, type CatalogAggregation, type CatalogDataset, type CatalogField } from '../catalog';
import type { AggregateSpec, DetailSpec, SpecFilter } from '../spec/schema';
import { buildMockSnapshotTableRows } from '@/lib/operations/sector-mock-data';
import type { DateWindow } from './dates';

export const DIMENSION_DEFAULT_LIMIT = 10;
export const TIME_SERIES_DEFAULT_LIMIT = 120;
export const TIME_BY_DIMENSION_DEFAULT_LIMIT = 1000;
export const AGGREGATE_MAX_LIMIT = 5000;
export const PERIOD_KEY = 'period';

export type CompileContext = {
  companyId: string;
  window: DateWindow | null;
  windowField: CatalogField | null;
  frequency: string | null;
};

export class SpecCompileError extends Error {}

export function quoteIdentifier(name: string): Prisma.Sql {
  return Prisma.raw(`"${name.replace(/"/g, '""')}"`);
}

export function fieldSql(field: CatalogField): Prisma.Sql {
  if (field.runtimeSql) return Prisma.sql`(${field.runtimeSql})`;
  if (field.resolver) throw new SpecCompileError(`${field.key} must be resolved before compiling`);
  return field.sqlExpression ? Prisma.raw(`(${field.sqlExpression})`) : quoteIdentifier(field.key);
}

/**
 * Customer group per row: the company's group map looked up by customer number
 * (leading zeros ignored, as in resolveCustomerGroup), else the customer's own name.
 */
export function customerGroupSql(groups: Map<string, string>): Prisma.Sql {
  const map = JSON.stringify(Object.fromEntries(groups));
  return Prisma.sql`COALESCE(
    ${map}::jsonb ->> regexp_replace(TRIM(COALESCE("customerId"::text, '')), '^0+([0-9])', '\\1'),
    NULLIF(TRIM("customerName"), '')
  )`;
}

function requireField(dataset: CatalogDataset, key: string): CatalogField {
  const field = getCatalogField(dataset, key);
  if (!field) throw new SpecCompileError(`Unknown field "${key}" in ${dataset.id}`);
  return field;
}

function requireTable(dataset: CatalogDataset): string {
  if (dataset.kind !== 'table' || !dataset.table) {
    throw new SpecCompileError(`${dataset.id} is not a SQL table dataset`);
  }
  return dataset.table;
}

const DEMO_COLUMN_TYPES: Record<CatalogField['type'], string> = {
  text: 'text',
  date: 'timestamp',
  number: 'double precision',
  currency: 'double precision',
  percent: 'double precision',
};

/** The dataset's table, or in Force Demo Mode the mock rows standing in for it under the same name. */
function tableSql(dataset: CatalogDataset, companyId: string): Prisma.Sql {
  const table = requireTable(dataset);
  if (!dataset.demoRows) return quoteIdentifier(table);
  const rows = buildMockSnapshotTableRows(table, {
    companyId,
    sectorCategory: dataset.demoRows.sectorCategory,
    endDate: new Date(`${dataset.demoRows.asOf}T12:00:00.000Z`),
  });
  const columns = dataset.fields
    .filter((field) => !field.sqlExpression && !field.resolver)
    .map((field) => Prisma.sql`${quoteIdentifier(field.key)} ${Prisma.raw(DEMO_COLUMN_TYPES[field.type])}`);
  return Prisma.sql`(
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS "demo_rows"("companyId" text, ${Prisma.join(columns, ', ')})
  ) AS ${quoteIdentifier(table)}`;
}

function aggregateSql(aggregation: CatalogAggregation, field: CatalogField): Prisma.Sql {
  const column = fieldSql(field);
  switch (aggregation) {
    case 'sum':
      return Prisma.sql`SUM(${column})::double precision`;
    case 'avg':
      return Prisma.sql`AVG(${column})::double precision`;
    case 'min':
      return Prisma.sql`MIN(${column})::double precision`;
    case 'max':
      return Prisma.sql`MAX(${column})::double precision`;
    case 'count':
      return Prisma.sql`COUNT(${column})::double precision`;
    case 'count_distinct':
      return Prisma.sql`COUNT(DISTINCT ${column})::double precision`;
  }
}

function comparisonOperator(operator: SpecFilter['operator']): string {
  switch (operator) {
    case 'gt':
      return '>';
    case 'gte':
      return '>=';
    case 'lt':
      return '<';
    case 'lte':
      return '<=';
    default:
      throw new SpecCompileError(`Unsupported comparison operator ${operator}`);
  }
}

function comparisonValueSql(field: CatalogField, value: string | number): Prisma.Sql {
  if (field.type === 'date') return Prisma.sql`${String(value)}::timestamp`;
  if (field.type === 'text') return Prisma.sql`${String(value)}`;
  return Prisma.sql`${String(value)}::double precision`;
}

/** Users say "Daikin Group" for the group saved as "Daikin", so a trailing "group" is not part of the match. */
export function containsNeedle(field: string, value: unknown): string {
  const needle = String(value ?? '');
  if (field !== 'customerGroup') return needle;
  return needle.trim().replace(/\s+group$/i, '').trim() || needle;
}

export function compileFilterClauses(dataset: CatalogDataset, filters: SpecFilter[]): Prisma.Sql[] {
  return filters.map((filter) => {
    const field = requireField(dataset, filter.field);
    const column = fieldSql(field);
    const value = String(filter.value);
    switch (filter.operator) {
      case 'contains':
        return Prisma.sql`${column}::text ILIKE ${`%${containsNeedle(filter.field, value)}%`}`;
      case 'contains_any': {
        const fields = (filter.fields?.length ? filter.fields : [filter.field]).map((key) => requireField(dataset, key));
        const clauses = fields.map((item) => Prisma.sql`${fieldSql(item)}::text ILIKE ${`%${value}%`}`);
        return Prisma.sql`(${Prisma.join(clauses, ' OR ')})`;
      }
      case 'eq':
        return Prisma.sql`${column}::text = ${value}`;
      case 'neq':
        return Prisma.sql`${column}::text <> ${value}`;
      default:
        return Prisma.sql`${column} ${Prisma.raw(comparisonOperator(filter.operator))} ${comparisonValueSql(field, filter.value)}`;
    }
  });
}

function baseWhereClauses(dataset: CatalogDataset, filters: SpecFilter[], context: CompileContext): Prisma.Sql[] {
  const clauses: Prisma.Sql[] = [Prisma.sql`"companyId" = ${context.companyId}`];
  if (dataset.scope) clauses.push(Prisma.sql`${quoteIdentifier(dataset.scope.field)} = ${dataset.scope.value}`);
  if (context.window && context.windowField) {
    const column = fieldSql(context.windowField);
    if (context.window.start) clauses.push(Prisma.sql`${column} >= ${context.window.start}`);
    if (context.window.end) clauses.push(Prisma.sql`${column} <= ${context.window.end}`);
  }
  if (context.frequency && dataset.frequencyField) {
    clauses.push(Prisma.sql`${fieldSql(requireField(dataset, dataset.frequencyField))} = ${context.frequency}`);
  }
  return [...clauses, ...compileFilterClauses(dataset, filters)];
}

function snapshotScopeClauses(dataset: CatalogDataset, context: CompileContext): Prisma.Sql[] {
  const clauses: Prisma.Sql[] = [Prisma.sql`"companyId" = ${context.companyId}`];
  if (dataset.scope) clauses.push(Prisma.sql`${quoteIdentifier(dataset.scope.field)} = ${dataset.scope.value}`);
  if (context.frequency && dataset.frequencyField) {
    clauses.push(Prisma.sql`${fieldSql(requireField(dataset, dataset.frequencyField))} = ${context.frequency}`);
  }
  return clauses;
}

type QuerySource = { from: Prisma.Sql; where: Prisma.Sql[] };

/**
 * Restricts snapshot tables so each record is counted once. Aggregates over
 * full daily copies always read one snapshot date per period.
 */
function querySource(
  dataset: CatalogDataset,
  filters: SpecFilter[],
  context: CompileContext,
  timeGrain: string | null,
  aggregate: boolean
): QuerySource {
  const table = tableSql(dataset, context.companyId);
  const snapshot = dataset.snapshot;
  if (!snapshot) return { from: table, where: [] };
  const snapshotColumn = fieldSql(requireField(dataset, snapshot.field));
  const scope = Prisma.join(snapshotScopeClauses(dataset, context), ' AND ');
  const overTime = Boolean(timeGrain);

  if (snapshot.latest === 'per_period' || (aggregate && snapshot.latest === 'latest_date')) {
    const windowClauses: Prisma.Sql[] = [
      ...compileFilterClauses(dataset, filters.filter((filter) => filter.field === snapshot.field)),
    ];
    if (context.window?.start) windowClauses.push(Prisma.sql`${snapshotColumn} >= ${context.window.start}`);
    if (context.window?.end) windowClauses.push(Prisma.sql`${snapshotColumn} <= ${context.window.end}`);
    const candidates = Prisma.join([scope, ...windowClauses], ' AND ');
    return {
      from: table,
      where: [timeGrain
        ? Prisma.sql`${snapshotColumn} IN (
            SELECT MAX(${snapshotColumn}) FROM ${table} WHERE ${candidates}
            GROUP BY date_trunc(${timeGrain}, ${snapshotColumn})
          )`
        : Prisma.sql`${snapshotColumn} = (SELECT MAX(${snapshotColumn}) FROM ${table} WHERE ${candidates})`],
    };
  }

  if (snapshot.latest === 'per_key') {
    const keys = Prisma.join(snapshot.keys.map((key) => fieldSql(requireField(dataset, key))), ', ');
    return {
      from: Prisma.sql`(
        SELECT DISTINCT ON (${keys}) *
        FROM ${table}
        WHERE ${scope}
        ORDER BY ${keys}, ${snapshotColumn} DESC
      ) AS "snapshot_rows"`,
      where: [],
    };
  }

  const historyRequested = Boolean(context.window) || filters.some((filter) => filter.field === snapshot.field);
  if (overTime || historyRequested) return { from: table, where: [] };
  return {
    from: table,
    where: [Prisma.sql`${snapshotColumn} = (SELECT MAX(${snapshotColumn}) FROM ${table} WHERE ${scope})`],
  };
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.max(Math.floor(parsed), 1), max);
}

export function aggregateLimit(spec: AggregateSpec): number {
  const fallback = !spec.timeGrain
    ? DIMENSION_DEFAULT_LIMIT
    : spec.dimensions.length > 0
      ? TIME_BY_DIMENSION_DEFAULT_LIMIT
      : TIME_SERIES_DEFAULT_LIMIT;
  return clampLimit(spec.limit, fallback, AGGREGATE_MAX_LIMIT);
}

export function detailLimit(spec: DetailSpec, dataset: CatalogDataset): number {
  return clampLimit(spec.limit, dataset.defaults.limit, dataset.defaults.maxLimit);
}

function sortDirection(direction: 'asc' | 'desc'): Prisma.Sql {
  return Prisma.raw(direction === 'asc' ? 'ASC' : 'DESC');
}

export function compileAggregateQuery(spec: AggregateSpec, dataset: CatalogDataset, context: CompileContext): Prisma.Sql {
  const source = querySource(dataset, spec.filters, context, spec.timeGrain || null, true);
  const measures = spec.measures.map((measure) => ({ measure, field: requireField(dataset, measure.field) }));
  const dimensions = spec.dimensions.map((key) => requireField(dataset, key));
  const dateField = spec.timeGrain ? requireField(dataset, dataset.dateField || '') : null;

  const selects: Prisma.Sql[] = [];
  const groupBy: Prisma.Sql[] = [];
  const notNull: Prisma.Sql[] = [];
  if (dateField && spec.timeGrain) {
    selects.push(Prisma.sql`date_trunc(${spec.timeGrain}, ${fieldSql(dateField)})::date AS ${quoteIdentifier(PERIOD_KEY)}`);
    groupBy.push(Prisma.raw(String(groupBy.length + 1)));
    notNull.push(Prisma.sql`${fieldSql(dateField)} IS NOT NULL`);
  }
  dimensions.forEach((dimension) => {
    selects.push(Prisma.sql`COALESCE(NULLIF(${fieldSql(dimension)}::text, ''), 'Unassigned') AS ${quoteIdentifier(dimension.key)}`);
    groupBy.push(Prisma.raw(String(groupBy.length + 1)));
    if (!dateField) notNull.push(Prisma.sql`${fieldSql(dimension)} IS NOT NULL`);
  });
  measures.forEach(({ measure, field }) => {
    selects.push(Prisma.sql`${aggregateSql(measure.aggregation, field)} AS ${quoteIdentifier(measure.field)}`);
  });

  const having = !dateField && measures[0]
    ? Prisma.sql`HAVING ${aggregateSql(measures[0].measure.aggregation, measures[0].field)} IS NOT NULL`
    : Prisma.empty;

  const sort = spec.sort.length > 0
    ? spec.sort
    : dateField
      ? [{ field: PERIOD_KEY, direction: 'asc' as const }]
      : [{ field: measures[0].measure.field, direction: 'desc' as const }];
  const orderBy = sort.map((item) => Prisma.sql`${quoteIdentifier(item.field)} ${sortDirection(item.direction)}`);

  const where = [...baseWhereClauses(dataset, spec.filters, context), ...source.where, ...notNull];
  // For a time series broken down by one entity, `limit` means "top N entities
  // across the full requested period", not "first N month/entity rows".
  if (dateField && dimensions.length === 1) {
    const dimension = dimensions[0];
    const topDimension = Prisma.sql`COALESCE(NULLIF(${fieldSql(dimension)}::text, ''), 'Unassigned')`;
    const total = aggregateSql(measures[0].measure.aggregation, measures[0].field);
    const topLimit = aggregateLimit(spec);
    return Prisma.sql`
      WITH "top_dimensions" AS (
        SELECT ${topDimension} AS "dimension_value"
        FROM ${source.from}
        WHERE ${Prisma.join(where, ' AND ')}
        GROUP BY 1
        HAVING ${total} IS NOT NULL
        ORDER BY ${total} DESC
        LIMIT ${topLimit}
      )
      SELECT ${Prisma.join(selects, ', ')}
      FROM ${source.from}
      WHERE ${Prisma.join([
        ...where,
        Prisma.sql`${topDimension} IN (SELECT "dimension_value" FROM "top_dimensions")`,
      ], ' AND ')}
      GROUP BY ${Prisma.join(groupBy, ', ')}
      ORDER BY ${quoteIdentifier(PERIOD_KEY)} ASC, ${quoteIdentifier(dimension.key)} ASC
    `;
  }
  return Prisma.sql`
    SELECT ${Prisma.join(selects, ', ')}
    FROM ${source.from}
    WHERE ${Prisma.join(where, ' AND ')}
    GROUP BY ${Prisma.join(groupBy, ', ')}
    ${having}
    ORDER BY ${Prisma.join(orderBy, ', ')}
    LIMIT ${aggregateLimit(spec)}
  `;
}

export function compileDetailQuery(spec: DetailSpec, dataset: CatalogDataset, context: CompileContext): Prisma.Sql {
  const source = dataset.snapshot?.latest === 'per_period'
    ? { from: tableSql(dataset, context.companyId), where: [] }
    : querySource(dataset, spec.filters, context, null, false);
  const columns = spec.columns.map((key) => requireField(dataset, key));
  const sort = spec.sort.length > 0 ? spec.sort : dataset.defaults.sort;
  const sortedKeys = new Set(sort.map((item) => item.field));
  const orderBy = [
    ...sort.map((item) => Prisma.sql`${fieldSql(requireField(dataset, item.field))} ${sortDirection(item.direction)}`),
    ...columns.filter((column) => !sortedKeys.has(column.key)).map((column) => Prisma.sql`${fieldSql(column)} ASC`),
  ];
  return Prisma.sql`
    SELECT ${Prisma.join(columns.map((column) => Prisma.sql`${fieldSql(column)} AS ${quoteIdentifier(column.key)}`), ', ')}
    FROM ${source.from}
    WHERE ${Prisma.join([...baseWhereClauses(dataset, spec.filters, context), ...source.where], ' AND ')}
    ${orderBy.length > 0 ? Prisma.sql`ORDER BY ${Prisma.join(orderBy, ', ')}` : Prisma.empty}
    LIMIT ${detailLimit(spec, dataset)}
  `;
}

export function frequencyProbeQuery(dataset: CatalogDataset, companyId: string): Prisma.Sql | null {
  if (!dataset.frequencyField || dataset.kind !== 'table' || !dataset.table) return null;
  const column = fieldSql(requireField(dataset, dataset.frequencyField));
  return Prisma.sql`
    SELECT ${column}::text AS "frequency"
    FROM ${tableSql(dataset, companyId)}
    WHERE "companyId" = ${companyId}
      AND ${column} IS NOT NULL
    GROUP BY 1
    ORDER BY CASE ${column}::text
      WHEN 'monthly' THEN 1
      WHEN 'weekly' THEN 2
      WHEN 'daily' THEN 3
      ELSE 4
    END
    LIMIT 1
  `;
}

export function maxDateQuery(dataset: CatalogDataset, dateField: CatalogField, companyId: string, frequency: string | null): Prisma.Sql {
  const table = tableSql(dataset, companyId);
  const frequencyClause = frequency && dataset.frequencyField
    ? Prisma.sql`AND ${fieldSql(requireField(dataset, dataset.frequencyField))} = ${frequency}`
    : Prisma.empty;
  const scopeClause = dataset.scope
    ? Prisma.sql`AND ${quoteIdentifier(dataset.scope.field)} = ${dataset.scope.value}`
    : Prisma.empty;
  return Prisma.sql`
    SELECT MAX(${fieldSql(dateField)}) AS "maxDate"
    FROM ${table}
    WHERE "companyId" = ${companyId}
      ${scopeClause}
      ${frequencyClause}
  `;
}
