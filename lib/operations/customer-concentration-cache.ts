import { hashCacheParts } from '@/lib/derived-api-cache';

export const CUSTOMER_CONCENTRATION_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const CUSTOMER_CONCENTRATION_CACHE_VERSION = 'customer-concentration-exposure-v11';

/** The 36 completed months ending on or before `endDate` (never later than today, UTC), newest first. */
export function completedConcentrationMonthKeys(endDate: Date): string[] {
  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const effectiveEnd = endDate.getTime() > todayUtc.getTime() ? todayUtc : endDate;
  const year = effectiveEnd.getUTCFullYear();
  const month = effectiveEnd.getUTCMonth();
  const day = effectiveEnd.getUTCDate();
  const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const endMonth = day >= lastDayOfMonth ? new Date(Date.UTC(year, month, 1)) : new Date(Date.UTC(year, month - 1, 1));
  return Array.from({ length: 36 }, (_, index) => {
    const d = new Date(Date.UTC(endMonth.getUTCFullYear(), endMonth.getUTCMonth() - index, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

export function customerConcentrationCacheParams(companyId: string, sectorCategory: string, monthKeys: string[]) {
  return {
    namespace: 'customer-concentration-exposure',
    cacheKey: hashCacheParts([companyId, sectorCategory, monthKeys[0], 'last-36-completed-months']),
    dataVersion: CUSTOMER_CONCENTRATION_CACHE_VERSION,
  };
}

export type CustomerConcentrationCachePayload = {
  executiveMonthly: any[];
  customerMonthly: any[];
  monthKeys: string[];
  sourceCoverage: Record<string, string>;
  cacheVersion?: string;
};
