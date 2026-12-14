import { hashCacheParts, readDerivedApiCache, writeDerivedApiCache } from '@/lib/derived-api-cache';
import { attachQuarterlySignalHistory, collectIndustryBriefSources } from '@/lib/industry-brief/sources';
import type { DailyIndustryBrief, IndustryBriefSourceRecord } from '@/lib/industry-brief/types';

export const INDUSTRY_BRIEF_CACHE_NAMESPACE = 'daily-industry-brief';
export const INDUSTRY_BRIEF_DATA_VERSION = 'v23-layered-company-context';
export const INDUSTRY_BRIEF_CACHE_TTL_SECONDS = 36 * 60 * 60;

const SOURCE_CACHE_NAMESPACE = 'daily-industry-brief-sources';
const SOURCE_DATA_VERSION = 'v15-quarterly-signal-history';
const SOURCE_CACHE_TTL_SECONDS = 36 * 60 * 60;

export type IndustryBriefSourceContext = {
  name: string;
  industry: string;
  segment: string;
  location: string;
  sectorKey?: string | null;
  industryGroupName?: string | null;
  industryGroupDescription?: string | null;
  profileText?: string | null;
  productContext?: string | null;
  customerContext?: string | null;
  marketThesisContext?: string | null;
};

export type IndustryBriefSourceBundle = {
  collectedAt: string;
  context: IndustryBriefSourceContext;
  records: IndustryBriefSourceRecord[];
};

export function industryBriefDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function industryBriefCacheKey(companyId: string, dateKey = industryBriefDateKey()): string {
  return hashCacheParts([companyId, dateKey]);
}

function sourceCacheKey(companyId: string, dateKey = industryBriefDateKey()): string {
  return hashCacheParts([companyId, dateKey, 'sources']);
}

export async function readCachedIndustryBrief(companyId: string): Promise<DailyIndustryBrief | null> {
  return readDerivedApiCache<DailyIndustryBrief>({
    namespace: INDUSTRY_BRIEF_CACHE_NAMESPACE,
    cacheKey: industryBriefCacheKey(companyId),
    dataVersion: INDUSTRY_BRIEF_DATA_VERSION,
  });
}

/** Reads the cached brief, first adding quarterly signal history to briefs cached before it was collected. */
export async function readCachedIndustryBriefWithSignalHistory(companyId: string): Promise<DailyIndustryBrief | null> {
  const brief = await readCachedIndustryBrief(companyId);
  if (!brief || !Array.isArray(brief.industryOutlook)) return brief;
  try {
    const industryOutlook = await attachQuarterlySignalHistory(brief.industryOutlook);
    if (!industryOutlook) return brief;
    const updated = { ...brief, industryOutlook };
    await writeCachedIndustryBrief(companyId, updated);
    return updated;
  } catch (error) {
    console.warn('Daily Industry Brief quarterly signal history backfill failed:', {
      companyId,
      error: String(error instanceof Error ? error.message : error).slice(0, 500),
    });
    return brief;
  }
}

export async function writeCachedIndustryBrief(companyId: string, brief: DailyIndustryBrief): Promise<void> {
  await writeDerivedApiCache({
    namespace: INDUSTRY_BRIEF_CACHE_NAMESPACE,
    cacheKey: industryBriefCacheKey(companyId),
    dataVersion: INDUSTRY_BRIEF_DATA_VERSION,
    payload: brief,
    ttlSeconds: INDUSTRY_BRIEF_CACHE_TTL_SECONDS,
  });
}

export async function getCachedIndustryBriefSources(params: {
  companyId: string;
  context: IndustryBriefSourceContext;
  force?: boolean;
}): Promise<IndustryBriefSourceBundle> {
  const cacheKey = sourceCacheKey(params.companyId);
  if (!params.force) {
    const cached = await readDerivedApiCache<IndustryBriefSourceBundle>({
      namespace: SOURCE_CACHE_NAMESPACE,
      cacheKey,
      dataVersion: SOURCE_DATA_VERSION,
    });
    if (cached?.records?.length) return cached;
  }

  const records = await collectIndustryBriefSources({ ...params.context, companyId: params.companyId });
  const bundle: IndustryBriefSourceBundle = {
    collectedAt: new Date().toISOString(),
    context: params.context,
    records,
  };
  await writeDerivedApiCache({
    namespace: SOURCE_CACHE_NAMESPACE,
    cacheKey,
    dataVersion: SOURCE_DATA_VERSION,
    payload: bundle,
    ttlSeconds: SOURCE_CACHE_TTL_SECONDS,
  });
  return bundle;
}
