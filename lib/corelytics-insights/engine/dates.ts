import { formatEstDate, utcMidnightForEstDate } from '@/lib/time/eastern';

export type DateWindow = { start: Date | null; end: Date | null };

export type RelativeUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * Calendar-aligned window ending on the anchor's date: "last 3 months" is the
 * anchor month plus the two before it, "last 1 year" starts January 1.
 */
export function resolveRelativeWindow(amount: number, unit: RelativeUnit, anchorDate: Date): { start: Date; end: Date } {
  const anchor = Number.isNaN(anchorDate.getTime()) ? new Date() : anchorDate;
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  const day = anchor.getUTCDate();
  const end = new Date(Date.UTC(year, month, day, 23, 59, 59, 999));
  if (unit === 'month') return { start: new Date(Date.UTC(year, month - (amount - 1), 1)), end };
  if (unit === 'quarter') {
    const quarterStartMonth = Math.floor(month / 3) * 3;
    return { start: new Date(Date.UTC(year, quarterStartMonth - (amount - 1) * 3, 1)), end };
  }
  if (unit === 'year') return { start: new Date(Date.UTC(year - (amount - 1), 0, 1)), end };
  const days = unit === 'week' ? amount * 7 : amount;
  return { start: new Date(Date.UTC(year, month, day - (days - 1))), end };
}

/** Fixed `YYYY-MM-DD` calendar dates; the end date is inclusive. */
export function resolveFixedWindow(start?: string, end?: string): DateWindow {
  const startDate = start ? new Date(start) : null;
  const endDate = end ? new Date(end) : null;
  if (endDate && !Number.isNaN(endDate.getTime())) endDate.setUTCHours(23, 59, 59, 999);
  return {
    start: startDate && !Number.isNaN(startDate.getTime()) ? startDate : null,
    end: endDate && !Number.isNaN(endDate.getTime()) ? endDate : null,
  };
}

/** Today's EST calendar date as a UTC-midnight anchor. */
export function estTodayAnchor(now: Date = new Date()): Date {
  return utcMidnightForEstDate(formatEstDate(now));
}

export function toYmd(value: Date | null): string | null {
  return value && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : null;
}
