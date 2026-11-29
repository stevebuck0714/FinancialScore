'use client';

import type { CSSProperties, ReactNode } from 'react';
import { formatEstDate, formatEstDateLabel } from '@/lib/time/eastern';

const REPORT_FIRM = 'Corelytics';

type Lender = {
  name?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

type Engagement = {
  company?: { name?: string | null } | null;
  tracker?: {
    preparedFor?: string | null;
    lender?: Lender | null;
    lenderName?: string | null;
    loanOfficerName?: string | null;
    proposedBorrower?: string | null;
    transactionType?: string | null;
    engagementType?: string | null;
    businessPurchasePrice?: string | null;
    preparedUnder?: string | null;
    engagementLetterDate?: string | null;
    reviewPeriodStart?: string | null;
    reviewPeriodEnd?: string | null;
    sbaLoanNumber?: string | null;
    engagementPartner?: string | null;
    teamLeadName?: string | null;
  } | null;
  cashProof?: { status?: string | null; lockedAt?: string | null } | null;
} | null;

type Earnings = { ttmEbitdaAnalysis: number; qoeTotalAdjustments: number; qualityOfEarnings: number };

// The Word exporter converts CSS pixels to half-points at 1.5×; 16px produces 12pt body text.
const page: CSSProperties = { fontFamily: 'Arial, sans-serif', fontSize: '16px', lineHeight: 1.45, color: '#1e293b', background: '#fff', maxWidth: '816px', padding: '24px 32px' };
const sectionTitle: CSSProperties = { fontSize: '20px', fontWeight: 700, color: '#0f172a', borderBottom: '2px solid #1F70C1', padding: '0 0 4px', margin: '0 0 10px' };
const bold: CSSProperties = { fontWeight: 700 };
const P = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => <p style={{ margin: '0 0 8px', ...style }}>{children}</p>;

const longDate = (value: string | null | undefined) =>
  value ? formatEstDateLabel(String(value).slice(0, 10), { year: 'numeric', month: 'long', day: 'numeric' }) : '[date]';
const monthLabel = (value: string | null | undefined) =>
  value && /^\d{4}-\d{2}/.test(value) ? formatEstDateLabel(`${value.slice(0, 7)}-01`, { year: 'numeric', month: 'long' }) : '';
const money = (value: number) =>
  `${value < 0 ? '-' : ''}$${Math.round(Math.abs(value)).toLocaleString('en-US')}`;

export default function QoeTransmittalLetter({ engagement, companyName, earnings }: { engagement: Engagement; companyName: string; earnings?: Earnings | null }) {
  const tracker = engagement?.tracker || {};
  const subject = engagement?.company?.name || companyName || '[Company]';
  const lender = tracker.lender || null;
  const addressee = tracker.preparedFor || lender?.name || tracker.lenderName || '[Lender]';
  const cityLine = [lender?.city, [lender?.state, lender?.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const addressLines = [lender?.address1, lender?.address2, cityLine].filter((line): line is string => !!line);
  const periodStart = monthLabel(tracker.reviewPeriodStart);
  const periodEnd = monthLabel(tracker.reviewPeriodEnd);
  const reviewPeriod = periodStart && periodEnd ? `${periodStart} through ${periodEnd}` : periodStart || periodEnd;
  const transaction = tracker.transactionType || tracker.engagementType || '';
  const signer = tracker.engagementPartner || tracker.teamLeadName || '[Engagement partner]';
  const cashProof = engagement?.cashProof;

  return (
    <div style={page}>
      <section data-report-section="Transmittal Letter">
        <div className="valuation-rich-print-hide" style={sectionTitle}>Transmittal Letter</div>
        <P>{longDate(formatEstDate())}</P>
        <div style={{ margin: '0 0 8px' }}>
          <div>{addressee}</div>
          {addressLines.map((line) => <div key={line}>{line}</div>)}
          {tracker.loanOfficerName ? <div>Attention: {tracker.loanOfficerName}</div> : null}
        </div>
        <P style={bold}>
          Re: Quality of Earnings Report with Cash Proof for {subject}
          {tracker.sbaLoanNumber ? ` (SBA loan number ${tracker.sbaLoanNumber})` : ''}
        </P>
        <P>
          {tracker.engagementLetterDate ? `At your request, under the engagement letter dated ${longDate(tracker.engagementLetterDate)}, ` : 'At your request, '}
          {REPORT_FIRM} has performed a quality of earnings analysis with a proof of cash of {subject} (the Company)
          {reviewPeriod ? ` for the period ${reviewPeriod}` : ''}
          {transaction ? ` in connection with the proposed ${transaction.toLowerCase()}` : ''}
          {tracker.proposedBorrower ? ` by ${tracker.proposedBorrower}` : ''}
          {tracker.businessPurchasePrice ? ` at a business purchase price of ${tracker.businessPurchasePrice}` : ''}.
          {tracker.preparedUnder ? ` The engagement was performed under ${tracker.preparedUnder}.` : ''}
        </P>
        <P>
          Our procedures normalized the Company&apos;s reported earnings for owner compensation, personal and discretionary
          expenses, non-recurring items, and one-time revenue, and tested reported revenue and cash balances against the
          Company&apos;s bank statements and income tax returns.
        </P>
        {earnings ? (
          <P style={bold}>
            For the trailing twelve months, EBITDA as reported was {money(earnings.ttmEbitdaAnalysis)}. Quality of earnings
            adjustments total {money(earnings.qoeTotalAdjustments)}, resulting in quality of earnings adjusted EBITDA of{' '}
            {money(earnings.qualityOfEarnings)}.
          </P>
        ) : (
          <P style={bold}>The quality of earnings figures are not available until the Company has at least one month of financial data.</P>
        )}
        <P>
          {cashProof?.status === 'LOCKED'
            ? `The cash proof was completed and locked${cashProof.lockedAt ? ` on ${formatEstDateLabel(cashProof.lockedAt, { year: 'numeric', month: 'long', day: 'numeric' })}` : ''}. Its results and any exceptions are presented in the Cash Proof section of this report.`
            : cashProof
              ? 'The cash proof is in progress; its current results and any open exceptions are presented in the Cash Proof section of this report.'
              : 'A cash proof has not been started for this engagement.'}
        </P>
        <P>
          Our procedures do not constitute an audit, review, or compilation of the Company&apos;s financial statements, and we
          do not express an opinion or any other form of assurance on them. This report is intended solely for the use of{' '}
          {addressee} in connection with the proposed transaction and should not be used for any other purpose.
        </P>
        <P>Sincerely,</P>
        <P style={{ margin: '24px 0 0' }}>{signer}</P>
        <P>{REPORT_FIRM}</P>
      </section>
    </div>
  );
}
