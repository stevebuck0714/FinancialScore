'use client';

import React, { useState } from 'react';
import { formatEstDateTime } from '@/lib/time/eastern';

export type InsightExplanation = {
  text: string;
  source: 'ai' | 'summary';
  generatedAt: string;
  dataAsOf: string | null;
};

export function isInsightExplanation(value: unknown): value is InsightExplanation {
  const record = value as InsightExplanation | null;
  return Boolean(record && typeof record.text === 'string' && typeof record.generatedAt === 'string');
}

function isStale(explanation: InsightExplanation, dataAsOf: string | null): boolean {
  if (!dataAsOf || !explanation.dataAsOf) return false;
  return new Date(dataAsOf).getTime() > new Date(explanation.dataAsOf).getTime();
}

/** On-click chart explanation. Pass `reportId` for saved reports (the server stores it) or `spec` for unsaved answers. */
export default function InsightsExplanation({
  companyId,
  reportId,
  spec,
  explanation,
  dataAsOf,
  onExplained,
}: {
  companyId: string;
  reportId?: string | null;
  spec?: unknown;
  explanation: InsightExplanation | null;
  dataAsOf: string | null;
  onExplained: (explanation: InsightExplanation) => void;
}) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const stale = explanation ? isStale(explanation, dataAsOf) : false;

  const explain = async () => {
    setError('');
    setIsLoading(true);
    try {
      const response = await fetch('/api/corelytics-insights/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reportId ? { companyId, reportId } : { companyId, spec }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !isInsightExplanation(data?.explanation)) {
        throw new Error(data?.error || 'Something went wrong writing the explanation. Please try again.');
      }
      onExplained(data.explanation);
    } catch (requestError: any) {
      setError(requestError?.message || 'Something went wrong writing the explanation. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div style={{ marginTop: '14px', padding: '12px 14px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Explanation</div>
        <button
          type="button"
          className="custom-report-no-print"
          onClick={explain}
          disabled={isLoading}
          style={{ border: '1px solid #1F70C1', borderRadius: '7px', background: '#eff6ff', color: '#1F70C1', padding: '5px 10px', fontSize: '12px', fontWeight: 700, cursor: isLoading ? 'wait' : 'pointer' }}
        >
          {isLoading ? 'Writing...' : explanation ? 'Refresh Explanation' : 'Explain'}
        </button>
      </div>
      {stale && explanation && (
        <div style={{ marginTop: '8px', padding: '6px 8px', borderRadius: '7px', background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: '12px', fontWeight: 700 }}>
          Data changed since this explanation (written {formatEstDateTime(explanation.generatedAt)}).
        </div>
      )}
      {explanation ? (
        <>
          <p style={{ margin: '8px 0 0', fontSize: '13px', color: '#1e293b', lineHeight: 1.55 }}>{explanation.text}</p>
          <div style={{ marginTop: '6px', fontSize: '11px', color: '#64748b' }}>
            Written {formatEstDateTime(explanation.generatedAt)}
            {explanation.source === 'summary' ? ' · Summary built directly from the chart\'s numbers' : ' · Every number checked against the chart'}
          </div>
        </>
      ) : (
        !isLoading && (
          <div className="custom-report-no-print" style={{ marginTop: '6px', fontSize: '12px', color: '#64748b' }}>
            Get a short written summary of what this chart shows.
          </div>
        )
      )}
      {error && <div style={{ marginTop: '8px', fontSize: '12px', color: '#b91c1c', fontWeight: 700 }}>{error}</div>}
    </div>
  );
}
