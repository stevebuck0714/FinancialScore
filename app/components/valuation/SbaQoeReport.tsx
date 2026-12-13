'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { formatEstDateLabel } from '@/lib/time/eastern';
import {
  SBA_QOE_REPORT_TITLE,
  type SbaQoeReport as SbaQoeReportModel,
  type SbaDiscussion,
  type SbaFigure,
  type SbaNarrative,
  type SbaSection,
  type SbaTable,
  type SbaTransmittalLetter,
} from '@/lib/qoe/sba-report';
import {
  createQoeReportFrontMatter,
  elementToWordSection,
  exportElementToWord,
  exportWordSections,
  safeWordFileName,
  type WordPageOrientation,
  type WordSection,
} from '@/lib/valuation/exportValuationWord';
import { SbaQoeFigure } from './SbaQoeFigure';

const LETTER_ID = 'sba-letter';
const LETTER_TITLE = 'Transmittal Letter';
const INTRO_ID = 'sba-intro';
const PORTRAIT_SECTIONS = new Set([LETTER_ID, INTRO_ID, 'sba-1', 'sba-mda']);
const orientationFor = (sectionId: string): WordPageOrientation => (PORTRAIT_SECTIONS.has(sectionId) ? 'portrait' : 'landscape');
const OPEN_CELL = /^(Open|Pending|Not provided|Not tracked)\b/;
const COVER_TITLE = 'SBA QoE and Cash Proof Engagement Summary';
const COVER_FOOTNOTE = 'All amounts are in U.S. dollars to the cent. "Open" marks an amount the available records cannot yet support.';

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
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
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
      <h3 data-word-heading="2" style={{ fontSize: '15px', fontWeight: 700, color: '#1e3a5f', margin: '0 0 8px' }}>
        {narrative.heading}
      </h3>
      {items}
    </div>
  );
}

const LOGO_SRC = '/corelytics-logo-wordmark.png';
// Artwork bounds inside the source PNG, which has wide transparent margins.
const LOGO_CROP = { x: 240, y: 208, width: 1700, height: 320 };
const LOGO_WIDTH = 300;
const LOGO_HEIGHT = Math.round((LOGO_WIDTH * LOGO_CROP.height) / LOGO_CROP.width);
const LOGO_PIXEL_RATIO = 3;

// A canvas rather than <img>: the Word exporter only rasterizes canvas and SVG elements.
function CorelyticsLogo() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const context = canvasRef.current?.getContext('2d');
      if (!context) return;
      context.clearRect(0, 0, context.canvas.width, context.canvas.height);
      context.drawImage(image, LOGO_CROP.x, LOGO_CROP.y, LOGO_CROP.width, LOGO_CROP.height, 0, 0, context.canvas.width, context.canvas.height);
    };
    image.src = LOGO_SRC;
  }, []);
  return (
    <div style={{ margin: '8px 0 28px' }}>
      <canvas
        ref={canvasRef}
        data-word-natural-size=""
        role="img"
        aria-label="Corelytics"
        width={LOGO_WIDTH * LOGO_PIXEL_RATIO}
        height={LOGO_HEIGHT * LOGO_PIXEL_RATIO}
        style={{ display: 'block', width: `${LOGO_WIDTH}px`, height: `${LOGO_HEIGHT}px` }}
      />
    </div>
  );
}

function SectionView({ section, selections, showTitle }: { section: SbaSection; selections: Record<string, boolean>; showTitle: boolean }) {
  const isIntro = section.id === INTRO_ID;
  const tables = section.tables.filter((table) => selections[table.id] !== false);
  const figures = (section.figures ?? []).filter((figure) => selections[figure.id] !== false);
  const hasContent = tables.length > 0 || figures.length > 0;
  const showNarrative = section.tables.length === 0 || hasContent;
  const body = section.groups ? (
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
      {section.discussionBeforeFigures && hasContent && section.discussion && <DiscussionView discussion={section.discussion} />}
      <FigureRows figures={figures} />
      {!section.discussionBeforeFigures && hasContent && section.discussion && <DiscussionView discussion={section.discussion} />}
    </>
  );
  return (
    <div style={{ fontFamily: 'Arial, sans-serif', color: '#1e293b', background: '#fff', padding: '8px 12px' }}>
      {isIntro && <CorelyticsLogo />}
      {(showTitle || isIntro) && (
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
        <div className="valuation-rich-print-hide" style={{ fontSize: '20px', fontWeight: 700, color: '#0f172a', borderBottom: '2px solid #1F70C1', padding: '0 0 4px', margin: '0 0 10px' }}>
          {LETTER_TITLE}
        </div>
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
            ? `The cash proof was completed and locked${cashProof.lockedAt ? ` on ${formatEstDateLabel(cashProof.lockedAt, { year: 'numeric', month: 'long', day: 'numeric' })}` : ''}. Its results are presented in Section 9 of this report.`
            : cashProof
              ? 'The cash proof is in progress; its current results are presented in Section 9 of this report.'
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
        <LetterP>Sincerely,</LetterP>
        <LetterP style={{ margin: '24px 0 0' }}>{letter.signer}</LetterP>
        <LetterP>Corelytics</LetterP>
      </section>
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

  const fileTitle = (sectionTitle?: string) => `${SBA_QOE_REPORT_TITLE}${sectionTitle ? ` - ${sectionTitle}` : ''} - ${companyName || 'Company'}`;

  useEffect(() => {
    if (!preview || preview.mode === 'view' || !report) return;
    const section = preview.sectionId === LETTER_ID ? { id: LETTER_ID, title: LETTER_TITLE } : report.sections.find((s) => s.id === preview.sectionId);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (cancelled || !cardRef.current || !section) return;
      if (preview.mode === 'print') {
        window.print();
        setPreview(null);
        return;
      }
      try {
        const title = fileTitle(section.title);
        await exportElementToWord(cardRef.current, { title, fileName: safeWordFileName(title), orientation: orientationFor(section.id), qoeBranding: true });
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

  const startDownloadAll = () => {
    if (exportingId || !report) return;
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
        const letterElement = root.querySelector<HTMLElement>(`[data-sba-section="${LETTER_ID}"]`);
        const sections: WordSection[] = letterElement ? [await elementToWordSection(letterElement, orientationFor(LETTER_ID), { heading: LETTER_TITLE })] : [];
        for (const [index, section] of report.sections.entries()) {
          if (cancelled) return;
          setDownloadAllIndex(index + 1);
          const element = root.querySelector<HTMLElement>(`[data-sba-section="${section.id}"]`);
          if (!element) continue;
          // The Introduction renders its own title under the logo.
          const wordSection = await elementToWordSection(element, orientationFor(section.id), { heading: section.title, hideHeading: section.id === INTRO_ID });
          sections.push(wordSection);
          if (section.id === INTRO_ID) {
            // Front matter is [cover, table of contents]; the cover runs on at the end of the Introduction.
            const [coverPage, ...rest] = await createQoeReportFrontMatter({ ...report.cover, title: COVER_TITLE, footnote: COVER_FOOTNOTE, hideWordmark: true, inline: true });
            wordSection.blocks.push(...coverPage.blocks);
            sections.push(...rest);
          }
        }
        const title = fileTitle();
        await exportWordSections(sections, { title, fileName: safeWordFileName(title), qoeBranding: true });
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

  const cover = report?.cover;
  const coverRows: Array<[string, string]> = cover
    ? [
        ['Report date', cover.reportDate],
        ['Engagement letter date', cover.engagementLetterDate || '—'],
        ['SBA loan number', cover.sbaLoanNumber || '—'],
        ['Complete seller documents received', cover.sellerDocumentsReceived],
        ['Periods under review', cover.periodsUnderReview || '—'],
        ['Transaction type', cover.transactionType || '—'],
        ['Business purchase price', cover.businessPurchasePrice || '—'],
        ['Prepared under', cover.preparedUnder || '—'],
        ['Modules engaged', cover.modulesEngaged],
        ['Engagement partner', cover.engagementPartner || '—'],
      ]
    : [];
  const cards: SbaSection[] = report ? [{ id: LETTER_ID, title: LETTER_TITLE, tables: [] }, ...report.sections] : [];
  const previewSection = preview ? cards.find((s) => s.id === preview.sectionId) ?? null : null;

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
          <div style={{ color: '#0f172a', fontSize: '28px', fontWeight: 800, marginBottom: '34px' }}>{COVER_TITLE}</div>
          {loading ? (
            <div style={{ fontSize: '14px', color: '#64748b' }}>Building the report…</div>
          ) : loadError ? (
            <div style={{ padding: '10px 12px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '13px' }}>
              The report could not be built: {loadError}
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gap: '8px', fontSize: '15px', color: '#1e293b', marginBottom: '28px' }}>
                <div><strong>Prepared for:</strong> {cover?.preparedFor || '—'}</div>
                <div><strong>Subject business:</strong> {cover?.subjectBusiness || companyName || '—'}</div>
                <div><strong>Proposed borrower:</strong> {cover?.proposedBorrower || '—'}</div>
              </div>
              <div style={{ border: '1px solid #cbd5e1', borderRadius: '8px', overflow: 'hidden' }}>
                {coverRows.map(([label, value], index) => (
                  <div key={label} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, .8fr) minmax(0, 1.2fr)', borderBottom: index === coverRows.length - 1 ? 0 : '1px solid #e2e8f0' }}>
                    <div style={{ padding: '10px 12px', background: '#eff6ff', color: '#1e3a5f', fontSize: '13px', fontWeight: 700 }}>{label}</div>
                    <div style={{ padding: '10px 12px', color: '#1e293b', fontSize: '13px' }}>{value}</div>
                  </div>
                ))}
              </div>
            </>
          )}
          <div style={{ marginTop: '22px', color: '#475569', fontSize: '12px', fontStyle: 'italic' }}>{COVER_FOOTNOTE}</div>
        </div>

        <div style={{ padding: '18px 22px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', color: '#334155', fontSize: '13px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <span>Select the reports to include in each section, then view, print, or download them.</span>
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
              title="Download every section as one Word document, each section starting on a new page"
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
              {downloadAllIndex !== null && report ? `Downloading ${downloadAllIndex + 1} of ${cards.length}...` : 'Download All'}
            </button>
          </div>
        </div>

        <div style={{ padding: '20px', display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          {cards.map((section) => (
            <div key={section.id} style={{ border: '1px solid #dbe5ef', borderRadius: '12px', padding: '14px 16px', background: '#ffffff', boxShadow: '0 1px 2px rgba(15, 23, 42, 0.05)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <div style={{ fontSize: '16px', fontWeight: 800, color: '#1e293b' }}>{section.title}</div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  {section.tables.length + (section.figures?.length ?? 0) > 1 && (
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
                    {[...section.tables, ...(section.figures ?? [])].map((table, index) => (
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
          ))}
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
            style={{ width: 'min(1400px, 96vw)', maxHeight: '90vh', overflowY: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid #cbd5e1', boxShadow: '0 20px 40px rgba(15,23,42,0.25)', padding: '16px' }}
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
            ) : (
              <SectionView section={previewSection} selections={selections} showTitle />
            )}
          </div>
        </div>
      )}

      {downloadAllIndex !== null && report && (
        <div ref={fullReportRef} aria-hidden="true" style={{ position: 'fixed', left: '-100000px', top: 0, width: '1400px', background: '#ffffff' }}>
          <div data-sba-section={LETTER_ID}>
            <LetterView letter={report.letter} />
          </div>
          {report.sections.map((section) => (
            <div key={section.id} data-sba-section={section.id}>
              <SectionView section={section} selections={selections} showTitle={false} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
