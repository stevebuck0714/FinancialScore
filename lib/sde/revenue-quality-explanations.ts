/** Shared by the Revenue Quality workspace (Details / Explain) and the printed reports. */

export type RevenueQualityMetricKey = 'topBucket' | 'cashGap' | 'dsoTrend' | 'arSpread';

export const REVENUE_QUALITY_METRIC_DETAILS: Record<RevenueQualityMetricKey, { description: string; whyItMatters: string }> = {
  topBucket: {
    description: 'Share of TTM revenue represented by the largest revenue bucket in available revenue breakdown data.',
    whyItMatters: 'Higher concentration increases buyer risk perception and can pressure valuation multiples.',
  },
  cashGap: {
    description: 'Average monthly difference between recognized revenue and collections proxy over the past 12 months.',
    whyItMatters: 'Persistent gaps can indicate collection pressure or recognition quality issues that raise diligence risk.',
  },
  dsoTrend: {
    description: 'Change in estimated days sales outstanding between current period and 12 months ago.',
    whyItMatters: 'Rising DSO ties up cash in receivables and can reduce near-term deal value confidence.',
  },
  arSpread: {
    description: 'Difference between AR growth rate and revenue growth rate over comparable trailing 12-month periods.',
    whyItMatters: 'AR growing faster than revenue can signal weaker collections quality and potential earnings conversion risk.',
  },
};

export type RevenueQualityFlagId = 'top-bucket' | 'dso-spike' | 'ar-vs-revenue' | 'cash-gap' | 'revenue-volatility';

export const REVENUE_QUALITY_FLAG_DETAILS: Record<RevenueQualityFlagId, { formula: string; why: string[] }> = {
  'top-bucket': {
    formula: 'Top bucket % = Largest revenue bucket / Total revenue breakdown',
    why: [
      'Higher bucket concentration can increase perceived concentration risk.',
      'Acquirers usually prefer diversified revenue sources by product/service/customer mix.',
    ],
  },
  'ar-vs-revenue': {
    formula: 'Spread = AR growth % - Revenue growth % (current TTM vs prior TTM)',
    why: [
      'Sales may be recognized faster than cash is collected.',
      'More revenue sitting in AR increases cash-flow risk and diligence scrutiny.',
      'Can indicate looser terms, slower collections, billing timing changes, or revenue-quality pressure.',
    ],
  },
  'dso-spike': {
    formula: 'DSO = Accounts Receivable / (Revenue / 365)',
    why: ['Higher DSO means cash takes longer to convert from sales.', 'Rising DSO can pressure liquidity and increase buyer execution risk.'],
  },
  'cash-gap': {
    formula: 'Gap % = (Revenue - Collections Proxy) / Revenue',
    why: [
      'Persistent positive gaps can mean collections are lagging revenue recognition.',
      'That raises questions on conversion quality and short-term cash reliability.',
    ],
  },
  'revenue-volatility': {
    formula: 'Coefficient of Variation = Std Dev (12M Revenue) / Mean (12M Revenue)',
    why: ['Higher volatility usually implies lower forecast confidence.', 'Lower predictability can compress valuation multiples.'],
  },
};
