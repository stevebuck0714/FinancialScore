export type ExtractedNumber = {
  raw: string;
  value: number;
  /** Half of the smallest step the written precision can express, e.g. "$1.9M" -> 50,000. */
  tolerance: number;
  isPercent: boolean;
  isMoney: boolean;
};

const SUFFIXES: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9 };

const NUMBER_PATTERN = /([$€£¥₹])?(-)?(\d[\d,]*(?:\.\d+)?)(\s?(?:k|m|b|thousand|million|billion)\b)?(\s?%| percentage points?| points?)?/gi;

/** Small whole numbers without units are counts and dates ("top 3", "Mar 31"). */
const MAX_FREE_INTEGER = 31;

export function extractNumbers(text: string): ExtractedNumber[] {
  const found: ExtractedNumber[] = [];
  for (const match of text.matchAll(NUMBER_PATTERN)) {
    const [raw, currency, minus, digits, suffix, unit] = match;
    const before = match.index ? text[match.index - 1] : '';
    if (!currency && /[A-Za-z]/.test(before || '')) continue;
    const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
    const multiplier = suffix ? SUFFIXES[suffix.trim().toLowerCase()] || 1 : 1;
    const base = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(base)) continue;
    const isPercent = Boolean(unit);
    const isMoney = Boolean(currency);
    found.push({
      raw: raw.trim(),
      value: (minus ? -1 : 1) * base * multiplier,
      tolerance: 0.5 * Math.pow(10, -decimals) * multiplier,
      isPercent,
      isMoney,
    });
  }
  return found;
}

function isFreeNumber(number: ExtractedNumber): boolean {
  if (number.isPercent || number.isMoney) return false;
  if (!Number.isInteger(number.value)) return false;
  if (number.value >= 1900 && number.value <= 2100) return true;
  return Math.abs(number.value) <= MAX_FREE_INTEGER;
}

function matches(candidate: ExtractedNumber, allowed: ExtractedNumber): boolean {
  if (candidate.isPercent !== allowed.isPercent) return false;
  const tolerance = Math.max(candidate.tolerance, allowed.tolerance, Math.abs(allowed.value) * 0.005);
  return Math.abs(Math.abs(candidate.value) - Math.abs(allowed.value)) <= tolerance;
}

/**
 * Every number in the explanation must restate (or round) a number from the facts.
 * Returns the numbers that do not, so callers can reject the text.
 */
export function unverifiedNumbers(explanation: string, facts: string[]): string[] {
  const allowed = facts.flatMap(extractNumbers);
  return extractNumbers(explanation)
    .filter((number) => !isFreeNumber(number))
    .filter((number) => !allowed.some((candidate) => matches(number, candidate)))
    .map((number) => number.raw);
}
