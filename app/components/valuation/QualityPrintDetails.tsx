import {
  REVENUE_QUALITY_FLAG_DETAILS,
  REVENUE_QUALITY_METRIC_DETAILS,
  type RevenueQualityFlagId,
  type RevenueQualityMetricKey,
} from '@/lib/sde/revenue-quality-explanations';
import {
  CUSTOMER_QUALITY_FLAG_DETAILS,
  CUSTOMER_QUALITY_METRIC_DETAILS,
  type CustomerQualityFlagId,
  type CustomerQualityMetricKey,
} from '@/lib/sde/customer-quality-explanations';
import {
  CASH_FLOW_QUALITY_FLAG_DETAILS,
  CASH_FLOW_QUALITY_METRIC_DETAILS,
  type CashFlowQualityFlagId,
  type CashFlowQualityMetricKey,
} from '@/lib/sde/cash-flow-quality-explanations';

const detailBox = { marginTop: '8px', padding: '8px', borderRadius: '6px', background: '#eef2ff', border: '1px solid #c7d2fe' } as const;
const detailLine = { fontSize: '11px', color: '#334155', lineHeight: 1.5 } as const;

function MetricDetailBox({ detail }: { detail: { description: string; whyItMatters: string } }) {
  return (
    <div style={detailBox}>
      <div style={detailLine}>
        <strong>Description:</strong> {detail.description}
      </div>
      <div style={{ ...detailLine, marginTop: '4px' }}>
        <strong>Why it matters:</strong> {detail.whyItMatters}
      </div>
    </div>
  );
}

function FlagDetailBox({ detail }: { detail: { formula: string; why: string[] } | undefined }) {
  if (!detail) return null;
  return (
    <div style={detailBox}>
      <div style={detailLine}>
        <strong>Formula:</strong> {detail.formula}
      </div>
      <div style={{ ...detailLine, marginTop: '4px' }}>
        <strong>Why it matters:</strong> {detail.why.join(' ')}
      </div>
    </div>
  );
}

export function RevenueQualityMetricDetail({ metric }: { metric: RevenueQualityMetricKey }) {
  return <MetricDetailBox detail={REVENUE_QUALITY_METRIC_DETAILS[metric]} />;
}

export function RevenueQualityFlagDetail({ flagId }: { flagId: string }) {
  return <FlagDetailBox detail={REVENUE_QUALITY_FLAG_DETAILS[flagId as RevenueQualityFlagId]} />;
}

export function CustomerQualityMetricDetail({ metric }: { metric: CustomerQualityMetricKey }) {
  return <MetricDetailBox detail={CUSTOMER_QUALITY_METRIC_DETAILS[metric]} />;
}

export function CustomerQualityFlagDetail({ flagId }: { flagId: string }) {
  return <FlagDetailBox detail={CUSTOMER_QUALITY_FLAG_DETAILS[flagId as CustomerQualityFlagId]} />;
}

export function CashFlowQualityMetricDetail({ metric }: { metric: CashFlowQualityMetricKey }) {
  return <MetricDetailBox detail={CASH_FLOW_QUALITY_METRIC_DETAILS[metric]} />;
}

export function CashFlowQualityFlagDetail({ flagId }: { flagId: string }) {
  return <FlagDetailBox detail={CASH_FLOW_QUALITY_FLAG_DETAILS[flagId as CashFlowQualityFlagId]} />;
}
