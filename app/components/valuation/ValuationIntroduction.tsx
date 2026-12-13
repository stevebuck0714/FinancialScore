'use client';

import type { CSSProperties } from 'react';
import { monthEndLabel } from '@/lib/valuation/report-branding';
import { ReportLogo } from './CorelyticsLogo';

const ACCOUNTING_SYSTEM_LABELS: Record<string, string> = {
  CSV_FILE: 'an uploaded trial balance',
  QUICKBOOKS: 'QuickBooks Online',
  QUICKBOOKS_DESKTOP: 'QuickBooks Desktop',
  QUICKBOOKS_ENTERPRISE: 'QuickBooks Enterprise',
  NETSUITE: 'NetSuite',
  SAGE_INTACCT: 'Sage Intacct',
  SAP_S4HANA: 'SAP S/4HANA',
  ORACLE_EBS: 'Oracle EBS',
  INFOR_CSI: 'Infor CSI',
  INFOR_M3: 'Infor M3',
  VISTA_CLOUD: 'Viewpoint Vista Cloud',
};

function accountingSystemLabel(system: string | null | undefined): string {
  const value = String(system || '').trim().toUpperCase();
  if (!value) return "the Company's accounting system";
  return (
    ACCOUNTING_SYSTEM_LABELS[value] ||
    value
      .toLowerCase()
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  );
}

const paragraph: CSSProperties = { fontSize: '14px', lineHeight: 1.5, color: '#1e293b', margin: '0 0 8px' };
const heading: CSSProperties = { fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 8px' };

export default function ValuationIntroduction({
  companyName,
  preparedFor,
  logoUrl,
  latestMonth,
  accountingSystem,
  marketSection,
  dataRoomSection,
}: {
  companyName: string;
  /** The consultant's firm; empty when the business prepared the report for itself. */
  preparedFor: string;
  /** The consultant firm's uploaded logo, shown in place of the Corelytics logo. */
  logoUrl?: string | null;
  /** Date or month of the latest financial period; the report is as of that month's end. */
  latestMonth: unknown;
  accountingSystem?: string | null;
  marketSection: string;
  dataRoomSection: string;
}) {
  const company = companyName || 'the Company';
  const recipient = preparedFor || company;
  const asOf = monthEndLabel(latestMonth);
  const sections: Array<{ heading: string; paragraphs: string[] }> = [
    {
      heading: 'Purpose',
      paragraphs: [
        `The purpose of our quality of earnings and valuation engagement is to provide an objective view of the degree to which the earnings of ${company} are cash or non-cash, recurring or non-recurring, and predictable, to provide adjusted earnings metrics, seller's discretionary earnings (SDE) and earnings before interest, taxes, depreciation and amortization (EBITDA), and to estimate the value of the business based on our findings${asOf ? ` as of ${asOf}` : ''}.`,
        `A quality of earnings report gives ${recipient} and the other intended users a clear picture of historical earnings and trends by adjusting reported income, SDE and EBITDA for owner compensation, personal and discretionary expenses, and non-recurring and non-operating revenue and expense items. The analysis assists the intended users in determining the sustainability and accuracy of the Company's earnings and the value those earnings support under the SDE, EBITDA and discounted cash flow (DCF) approaches.`,
        'This report provides a narrative explanation of the evidence, procedures and calculations used to arrive at the adjusted earnings metrics and the indicated values, together with our observations. Sufficient information is provided to permit the intended users to understand the data, reasoning and analyses underlying these results.',
      ],
    },
    {
      heading: 'Intended Users of the Report and Distribution',
      paragraphs: preparedFor
        ? [
            `This report was prepared for ${preparedFor} for the sole purpose of assisting in its advisory engagement with ${company}, including its evaluation of the Company's earnings and value.`,
            `Distribution of this report is restricted to ${preparedFor} and ${company}. Any other use of this report is unauthorized, and the information it contains should not be relied upon for any other purpose.`,
          ]
        : [
            `This report was prepared for ${company} for the sole purpose of assisting in its evaluation of the Company's earnings and value.`,
            `Distribution of this report is restricted to ${company}. Any other use of this report is unauthorized, and the information it contains should not be relied upon for any other purpose.`,
          ],
    },
    {
      heading: 'Not an Audit',
      paragraphs: [
        "A quality of earnings and valuation report is different from an audit. The purpose of an audit is to determine whether a company's financial statements present its financial performance and position fairly and in accordance with the applicable accounting standards. The purpose of this engagement is to identify the strengths and weaknesses in the Company's earnings that are likely to be of interest to the owner, a buyer and a seller regarding the ongoing earning power and value of the business as a going concern. Our procedures provide no audit, review, compilation or other form of assurance.",
      ],
    },
    {
      heading: 'Assumptions and Limiting Conditions',
      paragraphs: ['The analyses and observations in this report are subject to the assumptions and limiting conditions stated throughout this report.'],
    },
    {
      heading: 'Quality of Earnings and Valuation Procedure',
      paragraphs: [
        `Our analysis began with the receipt of financial and operating information about the Company, including the general ledger from ${accountingSystemLabel(accountingSystem)}, bank statements, tax returns and the other documents summarized in ${dataRoomSection}.`,
        `We reviewed this information together with information in the public domain, including the Company's website and the industry sources summarized in ${marketSection}. We also held discussions with the Company's owner and management. These sources, together with the analyses described later in this report, form the basis of our comments on the Company and its industry.`,
        'We then analyzed this information, calculated SDE and adjusted EBITDA, performed the quality of earnings analysis and estimated the value of the business under the SDE, EBITDA and DCF approaches using generally accepted approaches and methods.',
      ],
    },
  ];

  return (
    <div style={{ fontFamily: 'Arial, sans-serif', color: '#1e293b', background: '#fff', padding: '8px 12px' }}>
      <ReportLogo src={logoUrl} name={preparedFor} />
      <h2 style={{ fontSize: '20px', fontWeight: 700, color: '#0f172a', borderBottom: '2px solid #1F70C1', padding: '0 0 4px', margin: '0 0 14px' }}>Introduction</h2>
      {sections.map((section) => (
        <div key={section.heading} style={{ margin: '0 0 12px' }}>
          <h3 data-word-heading="2" style={heading}>
            {section.heading}
          </h3>
          {section.paragraphs.map((text) => (
            <p key={text} style={paragraph}>
              {text}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}
