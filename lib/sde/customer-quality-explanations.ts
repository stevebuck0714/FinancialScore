/** Shared by the Customer Quality workspace (Details / flags) and the printed reports. */

export type CustomerQualityMetricKey = 'top1' | 'top5' | 'hhi' | 'customerCount' | 'ttmRevenue';

export const CUSTOMER_QUALITY_METRIC_DETAILS: Record<CustomerQualityMetricKey, { description: string; whyItMatters: string }> = {
  top1: {
    description: 'Share of trailing 12-month revenue represented by the single largest customer.',
    whyItMatters: 'Higher single-customer dependency increases continuity risk and often lowers buyer confidence in projected cash flows.',
  },
  top5: {
    description: 'Combined share of trailing 12-month revenue represented by the top five customers.',
    whyItMatters: 'Buyer risk increases when a small cluster of customers controls most recurring revenue.',
  },
  hhi: {
    description: 'Herfindahl-Hirschman Index on trailing 12-month customer revenue shares (0-10,000 scale).',
    whyItMatters: 'Higher HHI indicates more concentrated demand and greater downside from customer churn or renegotiation.',
  },
  customerCount: {
    description: 'Distinct customers contributing revenue over the trailing 12-month period.',
    whyItMatters: 'A broader customer base usually lowers concentration risk and improves perceived durability of earnings.',
  },
  ttmRevenue: {
    description: 'Total trailing 12-month revenue in the customer-level sales records used for the concentration metrics.',
    whyItMatters: 'All customer shares above are measured against this total, so it sets the base for every concentration figure.',
  },
};

export type CustomerQualityFlagId = 'top1' | 'top5' | 'hhi';

export const CUSTOMER_QUALITY_FLAG_DETAILS: Record<CustomerQualityFlagId, { formula: string; why: string[] }> = {
  top1: {
    formula: 'Top 1 % = Largest customer TTM revenue / Total TTM revenue',
    why: ['Higher concentration increases downside if that customer churns or renegotiates.'],
  },
  top5: {
    formula: 'Top 5 % = Sum of top 5 customer TTM revenue / Total TTM revenue',
    why: ['When too much revenue is in a small customer set, earnings durability risk rises.'],
  },
  hhi: {
    formula: 'HHI = sum of squared customer revenue share percentages',
    why: ['Higher HHI means more concentration and greater dependency risk.'],
  },
};

export function customerQualityValuationNarrative(
  insights: { top1Pct: number; top5Pct: number },
  bench: { top1High: number; top5High: number },
): string {
  return insights.top1Pct > bench.top1High || insights.top5Pct > bench.top5High
    ? 'Customer concentration is materially above sector norms and may pressure risk-adjusted valuation multiples unless diversification actions are underway.'
    : 'Customer concentration is within an acceptable range versus sector norms and supports revenue durability in valuation discussions.';
}
