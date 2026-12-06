import type { CatalogFieldType } from '../catalog';

export type EngineColumn = {
  key: string;
  label: string;
  role: 'period' | 'dimension' | 'attribute' | 'measure' | 'column';
  type: CatalogFieldType;
  format?: 'currency' | 'unitCurrency' | 'percent' | 'number';
};

export type EngineValue = string | number | null;

export type EngineResult = {
  columns: EngineColumn[];
  rows: Array<Record<string, EngineValue>>;
  meta: {
    datasetId: string;
    mode: 'aggregate' | 'detail';
    /** Inclusive calendar dates (YYYY-MM-DD) actually queried. */
    resolvedDateRange: { start: string | null; end: string | null } | null;
    snapshotFrequency: string | null;
    rowCount: number;
    dataAsOf: string | null;
    warnings: string[];
    /** Set when the original Custom Reports builder produced the rows. */
    legacySource?: { tableName?: string; source?: string };
    /** Labels of datasets blended onto the main dataset, in spec order. */
    blendedDatasets?: string[];
    cache?: 'hit' | 'miss' | 'bypass';
  };
};
