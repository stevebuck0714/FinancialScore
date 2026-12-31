import type { Prisma } from '@prisma/client';

export type CatalogFieldType = 'text' | 'date' | 'number' | 'currency' | 'percent';

export type CatalogAggregation = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';

export type CatalogFieldRole = 'dimension' | 'measure' | 'date';

/** `restricted` fields are never exposed to the planner or query specification. */
export type CatalogSensitivity = 'normal' | 'sensitive' | 'restricted';

/** How a financial value rolls up across periods. */
export type CatalogPeriodBehavior = 'flow' | 'balance' | 'ratio';

export type CatalogField = {
  key: string;
  label: string;
  type: CatalogFieldType;
  role: CatalogFieldRole;
  synonyms: string[];
  /** Sensitive fields can be shown to users with access but are never sent to AI. */
  sensitivity: CatalogSensitivity;
  aggregations: CatalogAggregation[];
  defaultAggregation?: CatalogAggregation;
  format?: 'currency' | 'unitCurrency' | 'percent' | 'number';
  periodBehavior?: CatalogPeriodBehavior;
  /** Registry-only SQL; never accepted from AI or user input. */
  sqlExpression?: string;
  /** Computed per company at query time (customer group comes from saved and Infor group assignments). */
  resolver?: 'customerGroup';
  /** Query-time SQL set by the engine for `resolver` fields; values are bound parameters. */
  runtimeSql?: Prisma.Sql;
};

/**
 * `table` datasets compile to SQL against one company-scoped table.
 * The other kinds have dedicated loaders in the engine.
 */
export type CatalogDatasetKind =
  | 'table'
  | 'financial'
  | 'benchmark_comparison'
  | 'bamboohr_roster'
  | 'bamboohr_departments'
  | 'bamboohr_hiring';

export type CatalogFreshness =
  | { kind: 'table_created_at'; table: string }
  /** Newest of several timestamps, for datasets built from more than one source (for example forecasts with live actuals). */
  | { kind: 'latest_of'; sources: Array<{ table: string; column: string }> }
  | { kind: 'financial' }
  | { kind: 'bamboohr' }
  | { kind: 'operational_dataset'; datasetId: string };

export type CatalogEntityFilter = { field: string; entityType: string; synonyms: string[] };

/**
 * Snapshot tables store a full copy of their rows on every snapshot date.
 * `per_key`: keep the newest snapshot of each record (records dated by their own date field).
 * `latest_date`: detail tables without a date range show only the most recent snapshot date.
 */
export type CatalogSnapshot =
  | { field: string; latest: 'per_key'; keys: string[] }
  | { field: string; latest: 'latest_date' }
  /** Repeated full snapshots: use the last snapshot date in each time period (or in the date range). */
  | { field: string; latest: 'per_period' };

export type CatalogDataset = {
  id: string;
  label: string;
  description: string;
  synonyms: string[];
  kind: CatalogDatasetKind;
  table?: string;
  /** A registry-defined predicate applied in addition to the company boundary. */
  scope?: { field: string; value: string };
  dateField?: string;
  frequencyField?: string;
  snapshot?: CatalogSnapshot;
  fields: CatalogField[];
  entityFilters: CatalogEntityFilter[];
  defaults: {
    columns: string[];
    sort: Array<{ field: string; direction: 'asc' | 'desc' }>;
    limit: number;
    maxLimit: number;
  };
  supportsAggregate: boolean;
  supportsDetail: boolean;
  /** Offered to the AI planner. Unlisted datasets still run for saved reports. */
  listed: boolean;
  freshness: CatalogFreshness;
  /** Force Demo Mode: queries read the sector mock rows (as of this EST date) in place of `table`. */
  demoRows?: { sectorCategory: string; asOf: string };
};
