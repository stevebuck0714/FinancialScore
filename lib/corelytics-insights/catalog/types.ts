export type CatalogFieldType = 'text' | 'date' | 'number' | 'currency' | 'percent';

export type CatalogAggregation = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';

export type CatalogFieldRole = 'dimension' | 'measure' | 'date';

export type CatalogSensitivity = 'normal' | 'sensitive';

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
};

/**
 * `table` datasets compile to SQL against one company-scoped table.
 * The other kinds have dedicated loaders in the engine.
 */
export type CatalogDatasetKind =
  | 'table'
  | 'financial'
  | 'bamboohr_roster'
  | 'bamboohr_departments'
  | 'bamboohr_hiring';

export type CatalogFreshness =
  | { kind: 'table_created_at'; table: string }
  | { kind: 'financial' }
  | { kind: 'bamboohr' };

export type CatalogEntityFilter = { field: string; entityType: string; synonyms: string[] };

export type CatalogDataset = {
  id: string;
  label: string;
  description: string;
  synonyms: string[];
  kind: CatalogDatasetKind;
  table?: string;
  dateField?: string;
  frequencyField?: string;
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
};
