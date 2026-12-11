/** Shared by the Cash Flow Quality workspace (Details / Explain) and the printed reports. */

export type CashFlowQualityMetricKey = 'cashConversion' | 'maintenanceCapex' | 'capexGap' | 'fcfDurability';

export const CASH_FLOW_QUALITY_METRIC_DETAILS: Record<CashFlowQualityMetricKey, { description: string; whyItMatters: string }> = {
  cashConversion: {
    description:
      'TTM operating cash flow divided by TTM EBITDA. Operating cash flow is net income plus depreciation and amortization, adjusted for changes in receivables, inventory, and payables.',
    whyItMatters: 'Lenders and buyers rely on earnings that turn into cash, not accounting-only profitability.',
  },
  maintenanceCapex: {
    description:
      'Estimated annual reinvestment needed to sustain operations: the larger of TTM depreciation (excluding amortization of intangibles) and reported CapEx.',
    whyItMatters: 'Understating maintenance CapEx overstates the cash flow available to service debt.',
  },
  capexGap: {
    description: 'Maintenance CapEx estimate minus reported CapEx over the trailing 12 months (reported CapEx below zero is treated as zero).',
    whyItMatters: 'A positive gap suggests reinvestment has been deferred and may be needed after closing.',
  },
  fcfDurability: {
    description: 'Operating cash flow less maintenance CapEx, as a percentage of EBITDA.',
    whyItMatters: 'Shows how much of EBITDA remains as free cash after sustaining the asset base.',
  },
};

export type CashFlowQualityFlagId = 'cash-conversion-weak' | 'capex-gap' | 'fcf-weakness' | 'ocf-deterioration';

export const CASH_FLOW_QUALITY_FLAG_DETAILS: Record<CashFlowQualityFlagId, { formula: string; why: string[] }> = {
  'cash-conversion-weak': {
    formula: 'Cash Conversion % = TTM Operating Cash Flow / TTM EBITDA, where OCF = Net Income + D&A + Change in Working Capital',
    why: ['Lower conversion means EBITDA is not translating to cash efficiently.'],
  },
  'capex-gap': {
    formula: 'CapEx Gap = Maintenance CapEx estimate - Reported CapEx',
    why: ['Positive gaps can indicate deferred reinvestment and future cash needs.'],
  },
  'fcf-weakness': {
    formula: 'FCF Durability % = (Operating Cash Flow - Maintenance CapEx) / EBITDA',
    why: ['Shows how much EBITDA remains as durable cash after sustaining the business.'],
  },
  'ocf-deterioration': {
    formula: 'Trend compares current TTM vs prior TTM operating and free cash flow',
    why: ['Downward trend can reduce confidence in near-term cash generation.'],
  },
};
