import { benchmarkReportFields } from '@/lib/benchmarks/insights-fields';
import { financialReportFields } from '@/lib/custom-reports/report-data-catalog';
import { getReportDataset } from '@/lib/custom-reports/report-datasets';
import { monthLabel } from '@/lib/custom-reports/legacy-preview';
import type { CatalogDataset } from '../catalog';
import type { VisualizationSpec } from '../spec/schema';
import { aggregateLimit, detailLimit, PERIOD_KEY } from './sql';
import type { EngineResult } from './types';

function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isNumericType(type: string): boolean {
  return type === 'number' || type === 'currency' || type === 'percent';
}

/**
 * Shapes an engine result like the original `/api/custom-reports/preview`
 * response so the existing Custom Reports UI renders it unchanged.
 */
export function toLegacyPreviewPayload(spec: VisualizationSpec, dataset: CatalogDataset, result: EngineResult): Record<string, unknown> {
  const tableName = result.meta.legacySource?.tableName || getReportDataset(dataset.id)?.tableName || dataset.table;
  const measureColumns = result.columns.filter((column) => column.role === 'measure');
  const fields = measureColumns.map((column) => column.key);

  if (spec.mode === 'detail') {
    const dateColumn = result.columns.find((column) => column.key === dataset.dateField) || result.columns.find((column) => column.type === 'date');
    const previewRows = dataset.kind === 'table' && dateColumn
      ? result.rows
          .map((row) => {
            const date = new Date(String(row[dateColumn.key] || ''));
            if (Number.isNaN(date.getTime())) return null;
            return { month: monthLabel(date), monthDate: date.toISOString(), values: {} };
          })
          .filter(Boolean)
      : [];
    return {
      rows: previewRows,
      tableColumns: result.columns.map((column) => ({
        key: column.key,
        label: column.label,
        type: isNumericType(column.type) ? 'metric' : column.type === 'date' ? 'date' : 'text',
        format: isNumericType(column.type) ? column.format : undefined,
      })),
      tableRows: result.rows.map((row) => {
        const output: Record<string, unknown> = { values: {} };
        result.columns.forEach((column) => {
          if (isNumericType(column.type)) (output.values as Record<string, number>)[column.key] = toNumber(row[column.key]);
          else output[column.key] = row[column.key];
        });
        return output;
      }),
      fields: [],
      fieldCatalog: [],
      dataset: { id: dataset.id, label: dataset.label, tableName, limit: detailLimit(spec, dataset) },
    };
  }

  if (dataset.kind === 'financial') {
    return {
      rows: result.rows.map((row) => ({
        month: monthLabel(new Date(String(row[PERIOD_KEY]))),
        monthDate: String(row[PERIOD_KEY]),
        values: Object.fromEntries(fields.map((key) => [key, toNumber(row[key])])),
      })),
      tableColumns: [],
      tableRows: [],
      fields,
      fieldCatalog: [...financialReportFields, ...benchmarkReportFields].filter((item) => fields.includes(item.field)),
    };
  }

  const dimensionColumn = result.columns.find((column) => column.role === 'dimension');
  if (dimensionColumn && !spec.timeGrain) {
    const attributeColumns = result.columns.filter((column) => column.role === 'attribute');
    const named = result.rows.map((row) => ({
      name: String(row[dimensionColumn.key] ?? 'Unassigned'),
      ...Object.fromEntries(attributeColumns.map((column) => [column.key, row[column.key] ?? ''])),
      values: Object.fromEntries(fields.map((key) => [key, toNumber(row[key])])),
    }));
    return {
      rows: named.map((row) => ({ name: row.name, dimension: row.name, value: row.values[fields[0]], values: row.values })),
      tableColumns: [
        { key: 'name', label: dimensionColumn.label, type: 'text' },
        ...attributeColumns.map((column) => ({ key: column.key, label: column.label, type: 'text' })),
        ...measureColumns.map((column) => ({ key: column.key, label: column.label, type: 'metric', format: column.format })),
      ],
      tableRows: named,
      fields,
      fieldCatalog: [],
      dataset: {
        id: dataset.id,
        label: dataset.label,
        tableName,
        dimension: dimensionColumn.key,
        metric: fields[0],
        limit: aggregateLimit(spec),
        ...(result.meta.legacySource?.source ? { source: result.meta.legacySource.source } : {}),
      },
    };
  }

  if (dimensionColumn) {
    const byPeriod = new Map<string, Record<string, number>>();
    result.rows.forEach((row) => {
      const period = String(row[PERIOD_KEY]);
      const values = byPeriod.get(period) || {};
      values[String(row[dimensionColumn.key] ?? 'Unassigned')] = toNumber(row[fields[0]]);
      byPeriod.set(period, values);
    });
    return {
      rows: Array.from(byPeriod.entries()).map(([period, values]) => ({
        month: monthLabel(new Date(period)),
        monthDate: new Date(period).toISOString(),
        values,
      })),
      tableColumns: [],
      tableRows: [],
      fields,
      fieldCatalog: [],
      dataset: { id: dataset.id, label: dataset.label, tableName, dimension: dimensionColumn.key },
    };
  }

  return {
    rows: result.rows.map((row) => ({
      month: monthLabel(new Date(String(row[PERIOD_KEY]))),
      monthDate: new Date(String(row[PERIOD_KEY])).toISOString(),
      values: Object.fromEntries(fields.map((key) => [key, toNumber(row[key])])),
    })),
    tableColumns: [],
    tableRows: [],
    fields,
    fieldCatalog: [],
    dataset: { id: dataset.id, label: dataset.label, tableName },
  };
}
