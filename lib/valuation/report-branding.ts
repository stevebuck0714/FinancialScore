export const CORELYTICS_LOGO_SRC = '/corelytics-logo-wordmark.png';
/** Artwork bounds inside the Corelytics wordmark PNG, which has wide transparent margins. */
export const CORELYTICS_LOGO_CROP = { x: 240, y: 208, width: 1700, height: 320 };

/** Last day of the month containing `value`, e.g. "October 31, 2026"; empty when the value is not a date. */
export function monthEndLabel(value: unknown): string {
  const text = value instanceof Date ? value.toISOString() : String(value ?? '').trim();
  const iso = text.match(/^(\d{4})-(\d{1,2})/);
  let year: number;
  let month: number;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
  } else {
    const parsed = new Date(text);
    if (!text || Number.isNaN(parsed.getTime())) return '';
    year = parsed.getFullYear();
    month = parsed.getMonth() + 1;
  }
  return new Date(Date.UTC(year, month, 0)).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });
}
