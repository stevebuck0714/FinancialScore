'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { formatEstDateLabel } from '@/lib/time/eastern';
import {
  SBA_ENGAGEMENT_SUMMARY_TITLE,
  SBA_QOE_REPORT_TITLE,
  SBA_REPORT_PARTS,
  type SbaQoeReport as SbaQoeReportModel,
  type SbaDiscussion,
  type SbaEngagementGroup,
  type SbaFigure,
  type SbaNarrative,
  type SbaReportPart,
  type SbaSection,
  type SbaTable,
  type SbaTransmittalLetter,
} from '@/lib/qoe/sba-report';
import {
  createPrefixedTableOfContents,
  createReportPartHeading,
  createVerticalSpace,
  elementToWordSection,
  exportElementToWord,
  exportWordSections,
  safeWordFileName,
  waitForChartsToRender,
  wordBookmarkName,
  type PrefixedContentsEntry,
  type WordPageOrientation,
  type WordSection,
} from '@/lib/valuation/exportValuationWord';
import { SbaQoeFigure } from './SbaQoeFigure';
import { CorelyticsLogo } from './CorelyticsLogo';
import SbaQualityPages from './SbaQualityPages';

const LETTER_ID = 'sba-letter';
const LETTER_TITLE = 'Transmittal Letter – QoE and Cash Proof';
const COVER_ID = 'sba-cover';
const COVER_TITLE = 'Cover Page';
const COVER_REPORT_NAME = 'SBA Quality of Earnings Report with Cash Proof';
const PORTRAIT_SECTIONS = new Set([LETTER_ID, COVER_ID, 'sba-purpose', 'sba-1', 'sba-mda', 'sba-quality']);
const PART_ORDER: SbaReportPart[] = ['A', 'B', 'C'];
const orientationFor = (sectionId: string): WordPageOrientation => (PORTRAIT_SECTIONS.has(sectionId) ? 'portrait' : 'landscape');
const OPEN_CELL = /^(Open|Pending|Not provided|Not tracked)\b/;
const ENGAGEMENT_ID = 'sba-engagement';
/** Whether a section goes in Download Selected; stored with the table selections. */
const sectionSelectionKey = (sectionId: string) => `section:${sectionId}`;

const buttonStyle: CSSProperties = { padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: '12px', fontWeight: 700, cursor: 'pointer' };
const downloadButtonStyle: CSSProperties = { ...buttonStyle, border: '1px solid #1f70c1', background: '#eff6ff', color: '#1f70c1' };
// The Word exporter converts CSS pixels to half-points at 1.5×; 12px tables come out at 9pt.
const cellStyle: CSSProperties = { border: '1px solid #cbd5e1', padding: '5px 7px', fontSize: '12px', verticalAlign: 'top', color: '#1e293b' };

type PreviewMode = 'view' | 'print' | 'download';

function ReportTable({ table, newPage }: { table: SbaTable; newPage: boolean }) {
  return (
    <div data-word-keep="1" className={newPage ? 'valuation-section-print-page' : undefined} style={{ marginBottom: '18px', breakInside: 'avoid' }}>
      {!table.hideTitle && (
        <h3 data-word-heading="2" style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 6px' }}>
          {table.title}
        </h3>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: table.widths ? 'fixed' : 'auto' }}>
        {table.widths && (
          <colgroup>
            {table.widths.map((width, index) => (
              <col key={index} style={{ width }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {table.columns.map((column, index) => (
              <th
                key={column}
                style={{
                  ...cellStyle,
                  background: '#1e3a5f',
                  color: '#ffffff',
                  fontWeight: 700,
                  textAlign: table.numeric.includes(index) ? 'right' : 'left',
                  whiteSpace: table.nowrap?.includes(index) ? 'nowrap' : 'normal',
                }}
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex} style={{ background: row.tone === 'total' ? '#eff6ff' : row.tone === 'subtotal' ? '#f8fafc' : '#ffffff' }}>
              {row.cells.map((cell, index) => (
                <td
                  key={index}
                  style={{
                    ...cellStyle,
                    textAlign: table.numeric.includes(index) ? 'right' : 'left',
                    whiteSpace: table.numeric.includes(index) || table.nowrap?.includes(index) ? 'nowrap' : 'normal',
                    fontWeight: row.tone || index === 0 ? 700 : 400,
                    color: OPEN_CELL.test(cell) ? '#b45309' : cellStyle.color,
                    borderTop: row.tone === 'total' ? '2px solid #1e3a5f' : cellStyle.border,
                  }}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One line per fact under each heading; empty fields read "Not entered" in amber. */
function EngagementSummaryTable({ groups }: { groups: SbaEngagementGroup[] }) {
  const labelStyle: CSSProperties = { padding: '3px 10px', width: '34%', fontSize: '13px', fontWeight: 700, color: '#334155', borderBottom: '1px solid #e2e8f0', verticalAlign: 'top' };
  const valueStyle: CSSProperties = { padding: '3px 10px', fontSize: '13px', color: '#1e293b', borderBottom: '1px solid #e2e8f0', verticalAlign: 'top' };
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', border: '1px solid #cbd5e1' }}>
      <tbody>
        {groups.map((group) => [
          <tr key={group.heading}>
            <td colSpan={2} style={{ padding: '3px 10px', background: '#1e3a5f', color: '#ffffff', fontSize: '13px', fontWeight: 700 }}>
              {group.heading}
            </td>
          </tr>,
          ...group.items.map(([label, value]) => (
            <tr key={`${group.heading}-${label}`}>
              <td style={labelStyle}>{label}</td>
              <td style={{ ...valueStyle, color: value === 'Not entered' ? '#b45309' : valueStyle.color }}>{value}</td>
            </tr>
          )),
        ])}
      </tbody>
    </table>
  );
}

/** The combined engagement and cover details, opening Section B after its table of contents. */
function EngagementSummaryView({ groups }: { groups: SbaEngagementGroup[] }) {
  return (
    <div className="valuation-section-print-page" style={{ fontFamily: 'Arial, sans-serif', color: '#1e293b', background: '#fff', padding: '8px 12px' }}>
      <div style={{ color: '#0f172a', fontSize: '20px', fontWeight: 800, margin: '0 0 8px' }}>{SBA_ENGAGEMENT_SUMMARY_TITLE}</div>
      <EngagementSummaryTable groups={groups} />
    </div>
  );
}

const narrativeText: CSSProperties = { fontSize: '14px', lineHeight: 1.5, color: '#1e293b', margin: '0 0 8px' };

function NarrativeView({ narrative }: { narrative: SbaNarrative }) {
  const items: ReactNode[] = [];
  narrative.segments.forEach((segment, index) => {
    const key = `${segment.type}-${index}`;
    if (segment.type === 'bullet' || segment.type === 'numbered') {
      const previous = narrative.segments[index - 1];
      if (previous?.type === segment.type) return;
      const run = [];
      for (let i = index; narrative.segments[i]?.type === segment.type; i += 1) run.push(narrative.segments[i]);
      const List = segment.type === 'bullet' ? 'ul' : 'ol';
      items.push(
        <List key={key} style={{ ...narrativeText, paddingLeft: '22px' }}>
          {run.map((item, i) => (
            <li key={i} style={{ margin: '0 0 4px' }}>
              {'text' in item ? item.text : ''}
            </li>
          ))}
        </List>,
      );
    } else if (segment.type === 'heading') {
      items.push(
        <p key={key} style={{ ...narrativeText, fontWeight: 700, color: '#0f172a', margin: '10px 0 6px' }}>
          {segment.text}
        </p>,
      );
    } else if (segment.type === 'label') {
      items.push(
        <p key={key} style={narrativeText}>
          <strong>{segment.label}:</strong> {segment.text}
        </p>,
      );
    } else if (segment.type === 'table') {
      const columnCount = Math.max(...segment.rows.map((row) => row.length));
      items.push(
        <table key={key} style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', margin: '0 0 10px' }}>
          <tbody>
            {segment.rows.map((row, r) => (
              <tr key={r}>
                {Array.from({ length: columnCount }, (_, c) => (
                  <td key={c} style={{ padding: '5px 7px', border: '1px solid #cbd5e1', fontWeight: r === 0 ? 700 : 400, background: r === 0 ? '#eef2f7' : '#fff' }}>
                    {row[c] || ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
    } else {
      items.push(
        <p key={key} style={narrativeText}>
          {segment.text}
        </p>,
      );
    }
  });
  return (
    <div style={{ margin: '0 0 12px' }}>
      {narrative.heading && (
        <h3 data-word-heading="2" style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 8px' }}>
          {narrative.heading}
        </h3>
      )}
      {items}
    </div>
  );
}

type SectionContext = { companyId: string; companyName: string };

/** Exhibit J's quality pages render charts and fetch the Cash Proof tax returns; Word waits for both. */
async function waitForSectionReady(root: HTMLElement): Promise<void> {
  const started = Date.now();
  while (root.querySelector('[data-report-loading]') && Date.now() - started < 45000) {
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  await waitForChartsToRender(root);
}

function SectionView({ section, selections, showTitle, context }: { section: SbaSection; selections: Record<string, boolean>; showTitle: boolean; context: SectionContext }) {
  const tables = section.tables.filter((table) => selections[table.id] !== false);
  const figures = (section.figures ?? []).filter((figure) => selections[figure.id] !== false);
  const hasContent = tables.length > 0 || figures.length > 0 || !!section.qualityPages;
  const showNarrative = section.tables.length === 0 || hasContent;
  const body = section.qualityPages ? (
    <SbaQualityPages qualityPages={section.qualityPages} selections={selections} companyId={context.companyId} companyName={context.companyName} />
  ) : section.groups ? (
    section.groups.map((group, index) => {
      const table = tables.find((t) => t.id === group.tableId);
      const groupFigures = figures.filter((f) => group.figureIds.includes(f.id));
      if (!table && !groupFigures.length) return null;
      const sideBySide = groupFigures.length === 1 && !!group.discussion?.paragraphs.length;
      return (
        <div key={group.tableId}>
          {table && <ReportTable table={table} newPage={!!table.newPage && index > 0} />}
          {sideBySide ? (
            <div
              data-word-keep="1"
              data-word-columns="1"
              style={{ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '24px', alignItems: 'start', breakInside: 'avoid' }}
            >
              <SbaQoeFigure figure={groupFigures[0]} />
              {group.discussion && <DiscussionView discussion={group.discussion} />}
            </div>
          ) : (
            <>
              <FigureRows figures={groupFigures} />
              {group.discussion && <DiscussionView discussion={group.discussion} />}
            </>
          )}
        </div>
      );
    })
  ) : (
    <>
      {tables.map((table, index) => (
        <ReportTable key={table.id} table={table} newPage={!!table.newPage && index > 0} />
      ))}
      <FigureRows figures={figures} />
      {hasContent && section.discussion && <DiscussionView discussion={section.discussion} />}
    </>
  );
  return (
    <div style={{ fontFamily: 'Arial, sans-serif', color: '#1e293b', background: '#fff', padding: '8px 12px' }}>
      {showTitle && (
        <h2 style={{ fontSize: '20px', fontWeight: 700, color: '#0f172a', borderBottom: '2px solid #1F70C1', padding: '0 0 4px', margin: '0 0 14px' }}>
          {section.title}
        </h2>
      )}
      {showNarrative && section.narrative?.map((narrative) => <NarrativeView key={narrative.heading} narrative={narrative} />)}
      {body}
      {!showNarrative && !hasContent && <p style={{ fontSize: '13px', color: '#64748b' }}>No reports selected.</p>}
    </div>
  );
}

function FigureRows({ figures }: { figures: SbaFigure[] }) {
  const rows: SbaFigure[][] = [];
  for (const figure of figures) {
    const last = rows[rows.length - 1];
    if (figure.half && last?.length === 1 && last[0].half) last.push(figure);
    else rows.push([figure]);
  }
  return rows.map((row) =>
    row.length === 2 ? (
      <div key={row[0].id} data-word-keep="1" data-word-columns="1" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, max-content)', gap: '24px', breakInside: 'avoid' }}>
        {row.map((figure) => (
          <SbaQoeFigure key={figure.id} figure={figure} />
        ))}
      </div>
    ) : (
      <SbaQoeFigure key={row[0].id} figure={row[0]} />
    ),
  );
}

function DiscussionView({ discussion }: { discussion: SbaDiscussion }) {
  const findings = discussion.findings ?? [];
  if (!discussion.paragraphs.length && !findings.length) return null;
  return (
    <div style={{ marginTop: '4px' }}>
      <h3 data-word-heading="2" style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 8px' }}>
        {discussion.title}
      </h3>
      {findings.length > 0 && (
        <>
          <p style={{ fontSize: '14px', fontWeight: 700, color: '#1e293b', margin: '0 0 4px' }}>Key findings</p>
          <ul style={{ fontSize: '14px', lineHeight: 1.5, color: '#1e293b', margin: '0 0 12px', paddingLeft: '22px' }}>
            {findings.map((finding) => (
              <li key={finding} style={{ margin: '0 0 4px' }}>
                {finding}
              </li>
            ))}
          </ul>
        </>
      )}
      {discussion.paragraphs.map((paragraph, index) => (
        <p key={index} style={{ fontSize: '14px', lineHeight: 1.5, color: '#1e293b', margin: '0 0 10px' }}>
          {paragraph.heading && <strong>{paragraph.heading}.</strong>} {paragraph.text}
        </p>
      ))}
    </div>
  );
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join('; ')}; and ${items[items.length - 1]}`;
}

// The Word exporter converts CSS pixels to half-points at 1.5×; 16px produces 12pt body text.
const letterPage: CSSProperties = { fontFamily: 'Arial, sans-serif', fontSize: '16px', lineHeight: 1.45, color: '#1e293b', background: '#fff', maxWidth: '816px', padding: '24px 32px' };
const LetterP = ({ children, style }: { children: ReactNode; style?: CSSProperties }) => <p style={{ margin: '0 0 8px', ...style }}>{children}</p>;

function LetterView({ letter }: { letter: SbaTransmittalLetter }) {
  const cashProof = letter.cashProof;
  return (
    <div style={letterPage}>
      <section data-report-section={LETTER_TITLE}>
        <CorelyticsLogo />
        <LetterP>{letter.date}</LetterP>
        <div style={{ margin: '0 0 8px' }}>
          <div>{letter.addressee}</div>
          {letter.addressLines.map((line) => <div key={line}>{line}</div>)}
          {letter.attention ? <div>Attention: {letter.attention}</div> : null}
        </div>
        <LetterP style={{ fontWeight: 700 }}>
          Re: {SBA_QOE_REPORT_TITLE} for {letter.subject}
          {letter.sbaLoanNumber ? ` (SBA loan number ${letter.sbaLoanNumber})` : ''}
        </LetterP>
        <LetterP>
          {letter.engagementLetterDate ? `At your request, under the engagement letter dated ${letter.engagementLetterDate}, ` : 'At your request, '}
          Corelytics has performed a quality of earnings analysis with a proof of cash of {letter.subject} (the Company) for the period{' '}
          {letter.reviewPeriod}
          {letter.transaction ? ` in connection with the proposed ${letter.transaction.toLowerCase()}` : ''}
          {letter.proposedBorrower ? ` by ${letter.proposedBorrower}` : ''}
          {letter.businessPurchasePrice ? ` at a business purchase price of ${letter.businessPurchasePrice}` : ''}.
          {letter.preparedUnder ? ` The engagement was performed under ${letter.preparedUnder}.` : ''} The report is organized to support the
          lender&apos;s quality of earnings review under {letter.policyReference}.
        </LetterP>
        <LetterP>
          Our procedures compared the Company&apos;s general-ledger financial statements with its bank statements and income tax
          returns, tested reported revenue and expenses against bank deposits and disbursements, and normalized reported earnings for
          owner compensation, personal and discretionary expenses, and non-recurring items.
        </LetterP>
        {letter.ttm ? (
          <LetterP style={{ fontWeight: 700 }}>
            For the {letter.ttm.label} period, reported EBITDA was {letter.ttm.ebitda}. Net supported adjustments total{' '}
            {letter.ttm.adjustments}, resulting in supported normalized EBITDA of {letter.ttm.normalized} ({letter.earningsTable}).
          </LetterP>
        ) : (
          <LetterP style={{ fontWeight: 700 }}>
            Trailing twelve-month earnings are not yet presented because the Company&apos;s books for that period are incomplete.
          </LetterP>
        )}
        <LetterP>
          {cashProof?.status === 'LOCKED'
            ? `The cash proof was completed and locked${cashProof.lockedAt ? ` on ${formatEstDateLabel(cashProof.lockedAt, { year: 'numeric', month: 'long', day: 'numeric' })}` : ''}. Its results are presented in Section A of this report.`
            : cashProof
              ? 'The cash proof is in progress; its current results are presented in Section A of this report.'
              : 'A cash proof has not been started for this engagement.'}
        </LetterP>
        {letter.openItems.length ? (
          <LetterP>
            As of the date of this letter, the following remain open: {joinList(letter.openItems)}. Amounts that depend on these items are
            marked Open in the report.
          </LetterP>
        ) : null}
        <LetterP>
          Our procedures do not constitute an audit, review, or compilation of the Company&apos;s financial statements, and we do not
          express an opinion or any other form of assurance on them. This report is intended solely for the use of {letter.addressee} in
          connection with the proposed transaction and should not be used for any other purpose.
        </LetterP>
        <LetterP>
          This report provides a narrative explanation of the evidence, procedures and calculations used to arrive at the adjusted
          earnings metric, together with our observations. Sufficient information is provided to permit the intended users to understand
          the data, reasoning and analyses underlying the adjusted earnings metric.
        </LetterP>
        <LetterP>Sincerely,</LetterP>
        <LetterP style={{ margin: '24px 0 0' }}>{letter.signer}</LetterP>
        <LetterP>Corelytics</LetterP>
      </section>
    </div>
  );
}

const loanNumberFooter = (report: SbaQoeReportModel) => (report.cover.sbaLoanNumber ? `SBA Loan Number: ${report.cover.sbaLoanNumber}` : undefined);

function CoverView({ preparedFor, sbaLoanNumber, date }: { preparedFor: string; sbaLoanNumber: string; date: string }) {
  const line: CSSProperties = { fontSize: '16px', color: '#334155', margin: '0 0 8px' };
  return (
    <div style={{ ...letterPage, padding: '290px 32px 24px', textAlign: 'center' }}>
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <CorelyticsLogo />
      </div>
      <div style={{ fontSize: '32px', fontWeight: 800, color: '#0f172a', margin: '16px 0 20px' }}>{COVER_REPORT_NAME}</div>
      <p style={line}>
        <strong>Prepared for:</strong> {preparedFor || '—'}
      </p>
      <p style={line}>
        <strong>SBA Loan Number:</strong> {sbaLoanNumber || '—'}
      </p>
      <p style={line}>{date}</p>
    </div>
  );
}

export default function SbaQoeReport({ companyId, companyName, currencyLabel }: { companyId: string; companyName: string; currencyLabel?: string }) {
  const [report, setReport] = useState<SbaQoeReportModel | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const storageKey = `sbaQoeReportSelections_${companyId}`;
  const [selections, setSelections] = useState<Record<string, boolean>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  });
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState<{ sectionId: string; mode: PreviewMode } | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [downloadAllIndex, setDownloadAllIndex] = useState<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const fullReportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sba-qoe-report?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to build the SBA QoE Report');
        if (!cancelled) setReport(payload as SbaQoeReportModel);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Unable to build the SBA QoE Report');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const saveSelections = useCallback(() => {
    setSaveStatus('saving');
    try {
      localStorage.setItem(storageKey, JSON.stringify(selections));
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 2500);
    } catch {
      setSaveStatus('error');
      setTimeout(() => setSaveStatus('idle'), 3000);
    }
  }, [selections, storageKey]);

  const sectionContext: SectionContext = { companyId, companyName };
  const fileTitle = (sectionTitle?: string) => `${SBA_QOE_REPORT_TITLE}${sectionTitle ? ` - ${sectionTitle}` : ''} - ${companyName || 'Company'}`;

  useEffect(() => {
    if (!preview || preview.mode === 'view' || !report) return;
    const section =
      preview.sectionId === LETTER_ID
        ? { id: LETTER_ID, title: LETTER_TITLE }
        : preview.sectionId === COVER_ID
          ? { id: COVER_ID, title: COVER_TITLE }
          : report.sections.find((s) => s.id === preview.sectionId);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled || !cardRef.current || !section) return;
      await waitForSectionReady(cardRef.current);
      if (cancelled || !cardRef.current) return;
      if (preview.mode === 'print') {
        window.print();
        setPreview(null);
        return;
      }
      try {
        const title = fileTitle(section.title);
        await exportElementToWord(cardRef.current, { title, fileName: safeWordFileName(title), orientation: orientationFor(section.id), qoeBranding: true, footerLeftText: loanNumberFooter(report) });
      } catch (error) {
        console.error('Failed to export SBA QoE section to Word:', error);
        alert('Unable to export this section to Word. Please try again.');
      } finally {
        if (!cancelled) {
          setPreview(null);
          setExportingId(null);
        }
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // fileTitle only depends on companyName, which the report already reflects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, report]);

  const openSection = (sectionId: string, mode: PreviewMode) => {
    if (mode === 'download') {
      if (exportingId) return;
      setExportingId(sectionId);
    }
    setPreview({ sectionId, mode });
  };

  const isSectionIncluded = (sectionId: string) => selections[sectionSelectionKey(sectionId)] !== false;

  const startDownloadAll = () => {
    if (exportingId || !report) return;
    if (![LETTER_ID, COVER_ID, ...report.sections.map((s) => s.id)].some(isSectionIncluded)) {
      alert('Select at least one section to download.');
      return;
    }
    setExportingId('sba-all');
    setDownloadAllIndex(0);
  };

  useEffect(() => {
    if (downloadAllIndex === null || !report) return;
    let cancelled = false;
    const run = async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const root = fullReportRef.current;
        if (!root) throw new Error('SBA QoE report did not render');
        await waitForSectionReady(root);
        const included = report.sections.filter((s) => isSectionIncluded(s.id));
        const sections: WordSection[] = [];
        // Each part's pages are numbered with its letter, starting again at 1.
        let currentPart: SbaReportPart | null = null;
        const pushSection = (part: SbaReportPart, wordSection: WordSection) => {
          sections.push({ ...wordSection, pageNumberPrefix: part, restartPageNumbering: part !== currentPart });
          currentPart = part;
        };

        const letterElement = isSectionIncluded(LETTER_ID) ? root.querySelector<HTMLElement>(`[data-sba-section="${LETTER_ID}"]`) : null;
        if (letterElement) pushSection('A', await elementToWordSection(letterElement, orientationFor(LETTER_ID), { heading: LETTER_TITLE, hideHeading: true }));
        const coverElement = isSectionIncluded(COVER_ID) ? root.querySelector<HTMLElement>(`[data-sba-section="${COVER_ID}"]`) : null;
        if (coverElement) {
          const coverSection = await elementToWordSection(coverElement, orientationFor(COVER_ID), { heading: COVER_TITLE, hideHeading: true });
          coverSection.blocks.splice(1, 0, await createVerticalSpace(4300));
          pushSection('A', coverSection);
        }

        // Section B opens with its title, its table of contents and the Engagement Summary.
        const partBookmark = (part: SbaReportPart) => wordBookmarkName(`part_${part}`);
        const firstOfPart = (part: SbaReportPart) => included.find((s) => s.part === part)?.id;
        const firstExhibitId = firstOfPart('C');
        const contents: PrefixedContentsEntry[] = [
          { text: SBA_REPORT_PARTS.B.title, bookmark: partBookmark('B'), pagePrefix: 'B', level: 1 },
          { text: SBA_ENGAGEMENT_SUMMARY_TITLE, bookmark: wordBookmarkName(ENGAGEMENT_ID), pagePrefix: 'B', level: 2 },
          ...included.filter((s) => s.part === 'B').map((s): PrefixedContentsEntry => ({ text: s.title, bookmark: wordBookmarkName(s.id), pagePrefix: 'B', level: 2 })),
          ...(firstExhibitId ? [{ text: SBA_REPORT_PARTS.C.title, bookmark: partBookmark('C'), pagePrefix: 'C', level: 1 } as PrefixedContentsEntry] : []),
          ...included.filter((s) => s.part === 'C').map((s): PrefixedContentsEntry => ({ text: s.title, bookmark: wordBookmarkName(s.id), pagePrefix: 'C', level: 2 })),
        ];
        const addSectionBOpening = async () => {
          pushSection('B', {
            orientation: 'portrait',
            blocks: [
              ...(await createReportPartHeading(SBA_REPORT_PARTS.B.title, { bookmark: partBookmark('B'), intro: SBA_REPORT_PARTS.B.intro })),
              ...(await createPrefixedTableOfContents(contents)),
            ],
          });
          const engagementElement = root.querySelector<HTMLElement>(`[data-sba-section="${ENGAGEMENT_ID}"]`);
          if (engagementElement) {
            // The Engagement Summary draws its own title.
            pushSection('B', await elementToWordSection(engagementElement, 'portrait', { heading: SBA_ENGAGEMENT_SUMMARY_TITLE, hideHeading: true, bookmark: wordBookmarkName(ENGAGEMENT_ID) }));
          }
        };

        const firstOverviewId = firstOfPart('A');
        let sectionBAdded = false;
        for (const [index, section] of included.entries()) {
          if (cancelled) return;
          setDownloadAllIndex(index + 1);
          if (section.part !== 'A' && !sectionBAdded) {
            sectionBAdded = true;
            await addSectionBOpening();
          }
          const element = root.querySelector<HTMLElement>(`[data-sba-section="${section.id}"]`);
          if (!element) continue;
          const wordSection = await elementToWordSection(element, orientationFor(section.id), {
            heading: section.title,
            bookmark: wordBookmarkName(section.id),
          });
          if (section.id === firstOverviewId) wordSection.blocks.unshift(...(await createReportPartHeading(SBA_REPORT_PARTS.A.title, { bookmark: partBookmark('A') })));
          if (section.id === firstExhibitId) wordSection.blocks.unshift(...(await createReportPartHeading(SBA_REPORT_PARTS.C.title, { bookmark: partBookmark('C') })));
          pushSection(section.part, wordSection);
        }
        if (!sectionBAdded) await addSectionBOpening();
        const title = fileTitle();
        await exportWordSections(sections, { title, fileName: safeWordFileName(title), qoeBranding: true, footerLeftText: loanNumberFooter(report) });
      } catch (error) {
        console.error('Failed to export the SBA QoE report to Word:', error);
        alert('Unable to export the SBA QoE report to Word. Please try again.');
      } finally {
        if (!cancelled) {
          setDownloadAllIndex(null);
          setExportingId(null);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // Runs once per Download All; the index updates only drive the button label.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloadAllIndex === null, report]);

  const cards: SbaSection[] = report
    ? [{ id: LETTER_ID, part: 'A', title: LETTER_TITLE, tables: [] }, { id: COVER_ID, part: 'A', title: COVER_TITLE, tables: [] }, ...report.sections]
    : [];
  const previewSection = preview ? cards.find((s) => s.id === preview.sectionId) ?? null : null;
  const includedCount = cards.filter((card) => isSectionIncluded(card.id)).length;

  return (
    <div style={{ maxWidth: '1600px', margin: '0 auto', padding: '24px 20px 36px 20px' }}>
      <div style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden' }}>
        <div style={{ padding: '26px 28px', background: 'linear-gradient(135deg, #0f4c81 0%, #1f70c1 55%, #63a8e8 100%)' }}>
          <h1 style={{ fontSize: '34px', fontWeight: '800', color: '#ffffff', margin: '0 0 6px 0', letterSpacing: '-0.3px' }}>{SBA_QOE_REPORT_TITLE}</h1>
          <p style={{ margin: 0, fontSize: '20px', color: 'rgba(255,255,255,0.92)' }}>
            Prepared for: <strong>{companyName || 'Selected Company'}</strong>
            {currencyLabel ? ` · Currency: ${currencyLabel}` : ''}
          </p>
        </div>

        <div style={{ padding: '52px 12%', background: '#ffffff', borderBottom: '1px solid #cbd5e1' }}>
          <div style={{ color: '#0f172a', fontSize: '28px', fontWeight: 800, marginBottom: '34px' }}>Engagement Summary</div>
          {loading ? (
            <div style={{ fontSize: '14px', color: '#64748b' }}>Building the report…</div>
          ) : loadError ? (
            <div style={{ padding: '10px 12px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '13px' }}>
              The report could not be built: {loadError}
            </div>
          ) : (
            report && <EngagementSummaryTable groups={report.engagement} />
          )}
        </div>

        <div style={{ padding: '18px 22px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', color: '#334155', fontSize: '13px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <span>Check the sections to include in Download Selected. Use Expand to choose the reports within a section.</span>
          <div style={{ display: 'flex', gap: '8px' }}>
            {[true, false].map((checked) => (
              <button
                key={String(checked)}
                onClick={() => setSelections((prev) => ({ ...prev, ...Object.fromEntries(cards.map((card) => [sectionSelectionKey(card.id), checked])) }))}
                style={buttonStyle}
              >
                {checked ? 'Select all' : 'Clear all'}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={saveSelections}
              disabled={saveStatus === 'saving'}
              style={{
                padding: '8px 12px',
                borderRadius: '8px',
                border: saveStatus === 'saved' ? '1px solid #86efac' : saveStatus === 'error' ? '1px solid #fecaca' : '1px solid #1f70c1',
                background: saveStatus === 'saved' ? '#ecfdf5' : saveStatus === 'error' ? '#fef2f2' : '#1f70c1',
                color: saveStatus === 'saved' ? '#166534' : saveStatus === 'error' ? '#991b1b' : '#ffffff',
                fontSize: '12px',
                fontWeight: 700,
                cursor: saveStatus === 'saving' ? 'not-allowed' : 'pointer',
                opacity: saveStatus === 'saving' ? 0.75 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'error' ? 'Retry Save' : 'Save Selections'}
            </button>
            <button
              onClick={startDownloadAll}
              disabled={!!exportingId || !report}
              title="Download the checked sections as one Word document, each section starting on a new page"
              style={{
                padding: '8px 12px',
                borderRadius: '8px',
                border: '1px solid #1f70c1',
                background: '#eff6ff',
                color: '#1f70c1',
                fontSize: '12px',
                fontWeight: 700,
                cursor: exportingId || !report ? 'not-allowed' : 'pointer',
                opacity: exportingId && exportingId !== 'sba-all' ? 0.6 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              {downloadAllIndex !== null && report ? `Downloading ${downloadAllIndex + 1} of ${includedCount}...` : `Download Selected (${includedCount})`}
            </button>
          </div>
        </div>

        <div style={{ padding: '20px', display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          {PART_ORDER.flatMap((part) => [
            <div key={`part-${part}`} style={{ gridColumn: '1 / -1', fontSize: '18px', fontWeight: 800, color: '#0f172a', borderBottom: '2px solid #1F70C1', padding: '6px 0 4px', marginTop: part === 'A' ? 0 : '10px' }}>
              {SBA_REPORT_PARTS[part].title}
            </div>,
            ...cards.filter((card) => card.part === part).map((section) => (
            <div key={section.id} style={{ border: '1px solid #dbe5ef', borderRadius: '12px', padding: '14px 16px', background: '#ffffff', boxShadow: '0 1px 2px rgba(15, 23, 42, 0.05)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '16px', fontWeight: 800, color: '#1e293b', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isSectionIncluded(section.id)}
                    onChange={(e) => setSelections((prev) => ({ ...prev, [sectionSelectionKey(section.id)]: e.target.checked }))}
                    title="Include in Download Selected"
                    style={{ width: '16px', height: '16px' }}
                  />
                  {section.title}
                </label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  {section.tables.length + (section.figures?.length ?? 0) + (section.qualityPages?.pages.length ?? 0) > 1 && (
                    <button onClick={() => setExpanded((prev) => ({ ...prev, [section.id]: !prev[section.id] }))} style={buttonStyle}>
                      {expanded[section.id] ? 'Collapse' : 'Expand'}
                    </button>
                  )}
                  <button onClick={() => openSection(section.id, 'view')} style={buttonStyle}>View</button>
                  <button onClick={() => openSection(section.id, 'print')} style={buttonStyle}>Print</button>
                  <button
                    onClick={() => openSection(section.id, 'download')}
                    disabled={!!exportingId}
                    title="Download as a Word document"
                    style={{ ...downloadButtonStyle, cursor: exportingId ? 'not-allowed' : 'pointer', opacity: exportingId && exportingId !== section.id ? 0.6 : 1 }}
                  >
                    {exportingId === section.id ? 'Preparing...' : 'Download'}
                  </button>
                </div>
              </div>
              {expanded[section.id] && (
                <div style={{ marginTop: '10px', display: 'grid', gap: '10px' }}>
                  <div style={{ fontSize: '13px', color: '#64748b' }}>Select Reports</div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    {[...section.tables, ...(section.figures ?? []), ...(section.qualityPages?.pages ?? [])].map((table, index) => (
                      <label key={table.id} style={{ display: 'grid', gridTemplateColumns: '26px 1fr', gap: '10px', alignItems: 'start', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 10px' }}>
                        <input
                          type="checkbox"
                          checked={selections[table.id] !== false}
                          onChange={(e) => setSelections((prev) => ({ ...prev, [table.id]: e.target.checked }))}
                          style={{ marginTop: '3px' }}
                        />
                        <span style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                          {String.fromCharCode(65 + index)}. {table.title}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
            )),
          ])}
        </div>
      </div>

      {previewSection && (
        <div
          className="valuation-rich-print-modal"
          onClick={() => preview?.mode === 'view' && setPreview(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.5)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}
        >
          <div
            ref={cardRef}
            className="valuation-rich-print-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: 'min(1400px, 96vw / var(--app-scale, 1))', maxHeight: 'calc(90vh / var(--app-scale, 1))', overflowY: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #cbd5e1', boxShadow: '0 20px 40px rgba(15,23,42,0.25)', padding: '16px' }}
          >
            <style>{`
              @media print {
                @page { size: ${orientationFor(previewSection.id)}; }
                body * { visibility: hidden !important; }
                .valuation-rich-print-modal, .valuation-rich-print-modal * { visibility: visible !important; }
                .valuation-rich-print-modal {
                  position: absolute !important; top: 0 !important; left: 0 !important; right: 0 !important; bottom: auto !important;
                  display: block !important; padding: 0 !important; margin: 0 !important; background: #ffffff !important;
                  overflow: visible !important; height: auto !important; max-height: none !important; width: 100% !important;
                }
                .valuation-rich-print-card {
                  position: static !important; width: 100% !important; max-height: none !important; height: auto !important;
                  overflow: visible !important; border: none !important; box-shadow: none !important; border-radius: 0 !important;
                  padding: 0 !important; margin: 0 !important;
                }
                .valuation-rich-print-hide { display: none !important; }
                tr { break-inside: avoid; }
                .valuation-section-print-page { break-before: page; }
              }
            `}</style>
            <div className="valuation-rich-print-hide" style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '12px', marginBottom: '10px' }}>
              <button onClick={() => setPreview(null)} style={buttonStyle}>Close</button>
            </div>
            {previewSection.id === LETTER_ID && report ? (
              <LetterView letter={report.letter} />
            ) : previewSection.id === COVER_ID && report ? (
              <CoverView preparedFor={report.cover.preparedFor || report.letter.addressee} sbaLoanNumber={report.cover.sbaLoanNumber} date={report.cover.reportDate} />
            ) : (
              <SectionView section={previewSection} selections={selections} showTitle context={sectionContext} />
            )}
          </div>
        </div>
      )}

      {downloadAllIndex !== null && report && (
        <div ref={fullReportRef} aria-hidden="true" style={{ position: 'fixed', left: '-100000px', top: 0, width: '1400px', background: '#ffffff' }}>
          <div data-sba-section={ENGAGEMENT_ID}>
            <EngagementSummaryView groups={report.engagement} />
          </div>
          {isSectionIncluded(LETTER_ID) && (
            <div data-sba-section={LETTER_ID}>
              <LetterView letter={report.letter} />
            </div>
          )}
          {isSectionIncluded(COVER_ID) && (
            <div data-sba-section={COVER_ID}>
              <CoverView preparedFor={report.cover.preparedFor || report.letter.addressee} sbaLoanNumber={report.cover.sbaLoanNumber} date={report.cover.reportDate} />
            </div>
          )}
          {report.sections.filter((section) => isSectionIncluded(section.id)).map((section) => (
            <div key={section.id} data-sba-section={section.id}>
              <SectionView section={section} selections={selections} showTitle={false} context={sectionContext} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
