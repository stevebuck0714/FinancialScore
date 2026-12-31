import prisma from '@/lib/prisma';
import { getCatalog } from './index';
import { loadDemoModeSector, withDemoRows } from './demo-mode';
import type { CatalogDataset, CatalogField, CatalogFieldType } from './types';

const SAFE_FIELD = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const RESERVED_FIELDS = new Set(['companyId', 'datasetId', 'recordDate', 'externalId', 'dataMode']);
/** Replaced by a better dataset; kept runnable for saved reports but not offered to the planner. */
const SUPERSEDED_DATASET_KEYS = new Set(['bamboohr.revenue_billables_role_profitability']);

type StoredColumn = { name?: unknown; description?: unknown; type?: unknown };
type StoredSchema = { dimensions?: unknown; measures?: unknown; attributes?: unknown };

function columns(value: unknown): StoredColumn[] {
  return Array.isArray(value) ? value.filter((item): item is StoredColumn => Boolean(item && typeof item === 'object')) : [];
}

function fieldType(value: unknown): CatalogFieldType {
  return value === 'number' ? 'number' : value === 'date' ? 'date' : value === 'boolean' ? 'text' : 'text';
}

function fields(schema: StoredSchema): CatalogField[] {
  const seen = new Set<string>();
  const build = (items: StoredColumn[], role: 'dimension' | 'measure', store: 'dimensions' | 'measures' | 'attributes') => items.flatMap((column) => {
    const key = String(column.name || '');
    if (!SAFE_FIELD.test(key) || RESERVED_FIELDS.has(key) || seen.has(key)) return [];
    seen.add(key);
    const type = role === 'measure' ? 'number' : fieldType(column.type);
    return [{
      key,
      label: String(column.description || key.replace(/([a-z])([A-Z])/g, '$1 $2')).slice(0, 120),
      type,
      role,
      synonyms: [key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()],
      sensitivity: 'normal' as const,
      aggregations: role === 'measure' ? ['sum', 'avg', 'min', 'max', 'count'] : ['count', 'count_distinct'],
      ...(role === 'measure' ? { defaultAggregation: 'sum' as const, format: type === 'number' ? 'number' as const : undefined } : {}),
      sqlExpression: role === 'measure'
        ? `NULLIF("measures"->>'${key}', '')::double precision`
        : `("${store}"->>'${key}')`,
    }];
  });
  return [
    ...build(columns(schema.dimensions), 'dimension', 'dimensions'),
    ...build(columns(schema.measures), 'measure', 'measures'),
    ...build(columns(schema.attributes), 'dimension', 'attributes'),
  ];
}

export function operationalDatasetToCatalog(row: {
  id: string;
  datasetKey: string;
  label: string;
  description: string;
  grain: string;
  schema: unknown;
}): CatalogDataset | null {
  const sourceFields = fields((row.schema && typeof row.schema === 'object' ? row.schema : {}) as StoredSchema);
  if (sourceFields.length === 0) return null;
  return {
    id: `operational_${row.datasetKey.replace(/[^A-Za-z0-9_]/g, '_')}`,
    label: row.label,
    description: `${row.description} This company-specific operational dataset is ${row.grain === 'point_in_time' ? 'a point-in-time snapshot; do not sum it across dates.' : 'a dated activity dataset; measures can be aggregated over its date range.'}`,
    synonyms: [row.datasetKey.replace(/[._-]/g, ' '), row.label.toLowerCase()],
    kind: 'table',
    table: 'OperationalRecord',
    scope: { field: 'datasetId', value: row.id },
    dateField: 'recordDate',
    ...(row.grain === 'point_in_time' ? { snapshot: { field: 'recordDate', latest: 'per_period' as const } } : {}),
    fields: [
      { key: 'recordDate', label: 'Date', type: 'date', role: 'date', synonyms: ['date', 'period'], sensitivity: 'normal', aggregations: [] },
      ...sourceFields,
    ],
    entityFilters: sourceFields.filter((field) => field.role === 'dimension').slice(0, 6).map((field) => ({
      field: field.key,
      entityType: 'operational entity',
      synonyms: field.synonyms,
    })),
    defaults: {
      columns: ['recordDate', ...sourceFields.slice(0, 5).map((field) => field.key)],
      sort: [{ field: 'recordDate', direction: 'desc' }],
      limit: 250,
      maxLimit: 500,
    },
    supportsAggregate: true,
    supportsDetail: true,
    listed: !SUPERSEDED_DATASET_KEYS.has(row.datasetKey),
    freshness: { kind: 'operational_dataset', datasetId: row.id },
  };
}

/** Returns the static governed catalog plus live company-scoped operational datasets. */
export async function loadCompanyCatalog(companyId: string): Promise<CatalogDataset[]> {
  const [dynamic, demoSector] = await Promise.all([
    prisma.operationalDataset.findMany({
      where: { companyId, rowCount: { gt: 0 } },
      select: { id: true, datasetKey: true, label: true, description: true, grain: true, schema: true },
      orderBy: { datasetKey: 'asc' },
    }),
    loadDemoModeSector(companyId),
  ]);
  const catalog = [...getCatalog(), ...dynamic.map(operationalDatasetToCatalog).filter((dataset): dataset is CatalogDataset => Boolean(dataset))];
  return demoSector === null ? catalog : catalog.map((dataset) => withDemoRows(dataset, demoSector));
}

export async function loadCompanyCatalogDataset(companyId: string, datasetId: string): Promise<CatalogDataset | undefined> {
  return (await loadCompanyCatalog(companyId)).find((dataset) => dataset.id === datasetId);
}
