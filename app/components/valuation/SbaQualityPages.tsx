'use client';

import { useMemo } from 'react';
import type { SbaSection } from '@/lib/qoe/sba-report';
import { buildSdeValuationPreviewModel } from '@/lib/sde-valuation-preview-model';
import ValuationSdeSection5Preview from './ValuationSdeSection5Preview';

type Props = {
  qualityPages: NonNullable<SbaSection['qualityPages']>;
  selections: Record<string, boolean>;
  companyId: string;
  companyName: string;
};

/** SBA QoE section 8: the SDE valuation quality pages, each followed by the SBA discussion for that page. */
export default function SbaQualityPages({ qualityPages, selections, companyId, companyName }: Props) {
  const { inputs, pages } = qualityPages;
  const model = useMemo(
    () =>
      buildSdeValuationPreviewModel({
        monthly: inputs.monthly,
        sdeManualInputs: {},
        sdeMultiplier: 1,
        industrySectorCategory: null,
        companyIndustrySectorCategory: inputs.sectorCategory,
        customerQualityRecords: inputs.customerQualityRecords,
      }),
    [inputs],
  );
  const pageSelections = Object.fromEntries(pages.map((page) => [page.id, selections[page.id] !== false]));
  const footers = Object.fromEntries(
    pages
      .filter((page) => page.discussion.length > 0)
      .map((page) => [
        page.id,
        <div key={page.id} style={{ marginTop: '12px' }}>
          <div style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 8px' }}>Discussion</div>
          {page.discussion.map((paragraph, index) => (
            <p key={index} style={{ fontSize: '14px', lineHeight: 1.5, color: '#1e293b', margin: '0 0 10px' }}>
              {paragraph.text}
            </p>
          ))}
        </div>,
      ]),
  );

  if (!model) {
    return <p style={{ fontSize: '14px', color: '#64748b' }}>The quality pages need at least one month of financial data.</p>;
  }
  if (!pages.some((page) => pageSelections[page.id])) {
    return <p style={{ fontSize: '13px', color: '#64748b' }}>No reports selected.</p>;
  }
  return (
    <ValuationSdeSection5Preview
      model={model}
      monthly={inputs.monthly}
      selections={pageSelections}
      companyName={companyName}
      latestFinancialSource={null}
      sdeExecutiveSummaryApi={null}
      sdeExecutiveFinancialSummaryApi={null}
      sdeRecommendationsApi={[]}
      variant="qoe"
      companyId={companyId}
      hideReportHeader
      categoryFooters={footers}
      separateCategoryPages
    />
  );
}
