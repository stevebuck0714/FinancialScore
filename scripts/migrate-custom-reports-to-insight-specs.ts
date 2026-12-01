/**
 * Converts saved Custom Reports configs to Corelytics Insights specs.
 *
 *   npx tsx scripts/migrate-custom-reports-to-insight-specs.ts            dry run: conversion report only
 *   ... --parity                                                          also compare old vs new preview output
 *   ... --parity --include-delegated                                      also re-run reports that use the shared
 *                                                                         product / BambooHR builders (these can call
 *                                                                         BambooHR and rebuild Platos facts, like opening
 *                                                                         the report in the app)
 *   ... --company=<companyId>                                             limit to one company
 *   ... --parity --apply                                                  save `config.insightSpec` for reports that
 *                                                                         converted AND matched; never touches others
 *   ... --parity --apply --accept-deduplicated                            also save detail reports whose only change is
 *                                                                         dropping repeated snapshot rows
 *   ... --parity --apply --accept=<reportId>[,<reportId>]                 also save these reviewed reports even though
 *                                                                         their output differs
 *
 * Without --apply the script only reads. The engine cache is bypassed.
 */
import 'dotenv/config';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { buildLegacyPreview } from '../lib/custom-reports/legacy-preview';
import { resolveCompanyIndustrySectorCategory } from '../lib/industry-sector-resolver';
import { getCatalogDataset } from '../lib/corelytics-insights/catalog';
import { convertLegacyConfig } from '../lib/corelytics-insights/spec/from-legacy';
import { INSIGHT_SPEC_KEY, INSIGHT_SPEC_SOURCE_KEY, legacyConfigFingerprint } from '../lib/corelytics-insights/spec/saved';
import type { VisualizationSpec } from '../lib/corelytics-insights/spec/schema';
import { runSpec } from '../lib/corelytics-insights/engine/run';
import { toLegacyPreviewPayload } from '../lib/corelytics-insights/engine/legacy-payload';
import { usesLegacyBambooHr, usesLegacyProductDimension } from '../lib/corelytics-insights/engine/legacy-bridge';

type Outcome =
  | 'converted'
  | 'matched'
  | 'mismatched'
  | 'deduplicated'
  | 'needs_review'
  | 'legacy_error'
  | 'engine_error'
  | 'skipped_delegated';

const args = new Set(process.argv.slice(2));
const companyArg = process.argv.slice(2).find((arg) => arg.startsWith('--company='))?.split('=')[1];
const runParity = args.has('--parity');
const includeDelegated = args.has('--include-delegated');
const apply = args.has('--apply');
const acceptDeduplicated = args.has('--accept-deduplicated');
const acceptedReportIds = new Set(
  (process.argv.slice(2).find((arg) => arg.startsWith('--accept='))?.split('=')[1] || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
);

const NUMBER_TOLERANCE = 1e-6;

function sameValue(a: unknown, b: unknown, path: string, diffs: string[]) {
  if (diffs.length >= 5) return;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > NUMBER_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b))) diffs.push(`${path}: ${a} != ${b}`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
      diffs.push(`${path}: array vs non-array`);
      return;
    }
    if (a.length !== b.length) diffs.push(`${path}: length ${a.length} != ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) sameValue(a[i], b[i], `${path}[${i}]`, diffs);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    keys.forEach((key) => {
      const left = (a as Record<string, unknown>)[key];
      const right = (b as Record<string, unknown>)[key];
      if (left === undefined && right === undefined) return;
      sameValue(left, right, `${path}.${key}`, diffs);
    });
    return;
  }
  if ((a ?? null) !== (b ?? null)) diffs.push(`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

function canonicalRowOrder(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  return [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

// Detail tables sorted on non-unique columns return tied rows in arbitrary order, so compare them as sets.
/** True when every engine row also appears in the legacy rows and the engine returned fewer rows. */
function isSnapshotDeduplication(legacy: Record<string, unknown>, engine: Record<string, unknown>): boolean {
  const legacyRows = Array.isArray(legacy.tableRows) ? legacy.tableRows : [];
  const engineRows = Array.isArray(engine.tableRows) ? engine.tableRows : [];
  if (engineRows.length === 0 || engineRows.length >= legacyRows.length) return false;
  const legacyKeys = new Set(legacyRows.map((row) => JSON.stringify(row)));
  return engineRows.every((row) => legacyKeys.has(JSON.stringify(row)));
}

function comparePayloads(legacy: Record<string, unknown>, engine: Record<string, unknown>, unordered: boolean): string[] {
  const diffs: string[] = [];
  for (const key of ['rows', 'tableColumns', 'tableRows', 'fields']) {
    const left = legacy[key] ?? [];
    const right = engine[key] ?? [];
    if (unordered && key === 'tableRows') sameValue(canonicalRowOrder(left), canonicalRowOrder(right), key, diffs);
    else sameValue(left, right, key, diffs);
  }
  return diffs;
}

async function main() {
  if (apply && !runParity) throw new Error('--apply requires --parity so only matching reports are saved.');

  const reports = await prisma.$queryRaw<Array<{ id: string; companyId: string; title: string; config: any }>>(Prisma.sql`
    SELECT id, "companyId", title, config
    FROM "CustomReport"
    ${companyArg ? Prisma.sql`WHERE "companyId" = ${companyArg}` : Prisma.empty}
    ORDER BY "companyId", "updatedAt" DESC
  `);
  const companies = await prisma.company.findMany({
    where: { id: { in: Array.from(new Set(reports.map((report) => report.companyId))) } },
    select: { id: true, name: true, industrySectorCategory: true, forceOperationalMockData: true },
  });
  const companyById = new Map(companies.map((company) => [company.id, company]));

  const totals = new Map<Outcome, number>();
  const byCompany = new Map<string, Map<Outcome, number>>();
  const record = (companyId: string, outcome: Outcome) => {
    totals.set(outcome, (totals.get(outcome) || 0) + 1);
    const counts = byCompany.get(companyId) || new Map<Outcome, number>();
    counts.set(outcome, (counts.get(outcome) || 0) + 1);
    byCompany.set(companyId, counts);
  };
  const toApply: Array<{ id: string; spec: VisualizationSpec; source: string }> = [];

  for (const report of reports) {
    const company = companyById.get(report.companyId) || null;
    const label = `${company?.name || report.companyId} / ${report.title} (${report.id})`;
    const config = report.config || {};
    const conversion = convertLegacyConfig(config, resolveCompanyIndustrySectorCategory(company));
    if (conversion.status === 'needs_review') {
      record(report.companyId, 'needs_review');
      console.log(`NEEDS REVIEW  ${label}: ${conversion.reason}`);
      continue;
    }
    const spec = conversion.spec;
    const dataset = getCatalogDataset(spec.dataset)!;
    if (!runParity) {
      record(report.companyId, 'converted');
      console.log(`CONVERTED     ${label}: ${spec.dataset} ${spec.mode}`);
      continue;
    }
    if (!includeDelegated && (usesLegacyBambooHr(dataset) || usesLegacyProductDimension(spec, dataset))) {
      record(report.companyId, 'skipped_delegated');
      console.log(`SAME BUILDER  ${label}: runs the shared ${usesLegacyBambooHr(dataset) ? 'BambooHR' : 'product'} builder; not re-run`);
      continue;
    }

    let legacyBody: Record<string, unknown>;
    try {
      const legacy = await buildLegacyPreview(report.companyId, config, company);
      if (legacy.status !== 200) {
        record(report.companyId, 'legacy_error');
        console.log(`LEGACY ERROR  ${label}: ${String(legacy.body.error || legacy.status)}`);
        continue;
      }
      legacyBody = legacy.body;
    } catch (error: any) {
      record(report.companyId, 'legacy_error');
      console.log(`LEGACY ERROR  ${label}: ${error?.message || error}`);
      continue;
    }

    let engineBody: Record<string, unknown>;
    try {
      const result = await runSpec(report.companyId, spec, { cache: false });
      engineBody = toLegacyPreviewPayload(spec, dataset, result);
    } catch (error: any) {
      record(report.companyId, 'engine_error');
      console.log(`ENGINE ERROR  ${label}: ${error?.message || error}`);
      continue;
    }

    const diffs = comparePayloads(legacyBody, engineBody, spec.mode === 'detail');
    if (diffs.length === 0) {
      record(report.companyId, 'matched');
      console.log(`MATCHED       ${label}`);
      toApply.push({ id: report.id, spec, source: legacyConfigFingerprint(config) });
    } else if (spec.mode === 'detail' && dataset.snapshot && isSnapshotDeduplication(legacyBody, engineBody)) {
      record(report.companyId, 'deduplicated');
      const legacyCount = (legacyBody.tableRows as unknown[]).length;
      const engineCount = (engineBody.tableRows as unknown[]).length;
      console.log(`DEDUPLICATED  ${label}: ${legacyCount} rows -> ${engineCount} (repeated snapshot rows removed)`);
      if (acceptDeduplicated) toApply.push({ id: report.id, spec, source: legacyConfigFingerprint(config) });
    } else {
      record(report.companyId, 'mismatched');
      console.log(`MISMATCHED    ${label}\n    ${diffs.join('\n    ')}`);
      if (acceptedReportIds.has(report.id)) {
        console.log('    accepted after review; will be saved with --apply');
        toApply.push({ id: report.id, spec, source: legacyConfigFingerprint(config) });
      }
    }
  }

  console.log('\nBy company:');
  byCompany.forEach((counts, companyId) => {
    const name = companyById.get(companyId)?.name || companyId;
    console.log(`  ${name}: ${Array.from(counts.entries()).map(([outcome, count]) => `${outcome}=${count}`).join(', ')}`);
  });
  console.log(`\nTotal reports: ${reports.length}`);
  totals.forEach((count, outcome) => console.log(`  ${outcome}: ${count}`));

  if (!apply) {
    console.log('\nDry run only. Nothing was written.');
    return;
  }
  for (const item of toApply) {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE "CustomReport"
      SET config = config || jsonb_build_object(
        ${INSIGHT_SPEC_KEY}::text, ${JSON.stringify(item.spec)}::jsonb,
        ${INSIGHT_SPEC_SOURCE_KEY}::text, ${item.source}::text
      )
      WHERE id = ${item.id}
    `);
  }
  console.log(`\nSaved insightSpec on ${toApply.length} report(s). updatedAt was not changed.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
