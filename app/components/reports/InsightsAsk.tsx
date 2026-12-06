'use client';

import React, { useEffect, useRef, useState } from 'react';
import { formatEstDateTime } from '@/lib/time/eastern';
import CustomReportPreview from './CustomReportPreview';
import type { SavedCustomReport } from './InsightsLibrary';
import InsightsExplanation, { type InsightExplanation } from './InsightsExplanation';
import InsightsQueryEditor, { type QueryField } from './InsightsQueryEditor';

type ShowYourWork = {
  dataset: string;
  measures: string[];
  columns: string[];
  groupedBy: string | null;
  timeGrain: string | null;
  filters: string[];
  dateRange: string;
  snapshotFrequency: string | null;
  rowCount: number;
  dataAsOf: string | null;
  warnings: string[];
};

type AskAnswer = {
  summary: string;
  spec: any;
  reportConfig: any;
  preview: { rows?: any[]; tableRows?: any[]; tableColumns?: any[]; dataAsOf?: string | null; warnings?: string[] };
  showYourWork: ShowYourWork;
  queryFields?: QueryField[];
  explanation?: InsightExplanation;
};

type ThreadItem =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'answer'; answer: AskAnswer }
  | { id: string; role: 'message'; text: string; tone: 'info' | 'error' };

const CHART_TYPES = [
  { id: 'line', label: 'Line', description: 'Trend metrics over time.' },
  { id: 'multi_line', label: 'Multi-Line', description: 'Compare two or more trends on one chart.' },
  { id: 'bar', label: 'Bar', description: 'Compare categories, periods, or accounts.' },
  { id: 'grouped_bar', label: 'Grouped Bar', description: 'Show side-by-side bars by period.' },
  { id: 'stacked_bar', label: 'Stacked Bar', description: 'Show multiple components stacked by period.' },
  { id: 'combo', label: 'Combo', description: 'Mix bars and lines with optional dual axes.' },
  { id: 'table', label: 'Table', description: 'Detailed rows for review and export.' },
  { id: 'pie', label: 'Pie', description: 'Show proportional mix for one period.' },
] as const;

function chartTypeButtonStyle(active: boolean, disabled: boolean): React.CSSProperties {
  return {
    border: active ? '1px solid #1F70C1' : '1px solid #cbd5e1',
    borderRadius: '999px',
    background: active ? '#eff6ff' : '#fff',
    color: active ? '#1F70C1' : '#475569',
    padding: '4px 10px',
    fontSize: '12px',
    fontWeight: 700,
    cursor: disabled ? 'not-allowed' : 'pointer',
  };
}

const DUPLICATE_KEYS = ['dataset', 'mode', 'measures', 'dimensions', 'timeGrain', 'columns', 'filters', 'dateRange', 'limit'];

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** What a chart computes, ignoring its title, description, and chart styling. */
function specDataKey(spec: any): string | null {
  if (!spec || typeof spec !== 'object') return null;
  const relevant: Record<string, unknown> = {};
  DUPLICATE_KEYS.forEach((key) => {
    if (key === 'measures' && Array.isArray(spec.measures)) {
      relevant.measures = spec.measures.map((measure: any) => ({ field: measure.field, aggregation: measure.aggregation }));
    } else {
      relevant[key] = spec[key];
    }
  });
  return stableStringify(relevant);
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now() + Math.random());
}

function requestText(config: any): string {
  return String(config?.sourcePrompt || config?.aiReportRequest || config?.userPrompt || config?.prompt || '').trim();
}

const sectionLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '11px',
  color: '#64748b',
  fontWeight: 800,
  textTransform: 'uppercase',
  marginBottom: '4px',
};

function ShowYourWorkPanel({ work }: { work: ShowYourWork }) {
  const rows: Array<[string, string]> = [
    ['Dataset', work.dataset],
    ...(work.measures.length ? [['Measures', work.measures.join(', ')] as [string, string]] : []),
    ...(work.columns.length ? [['Columns', work.columns.join(', ')] as [string, string]] : []),
    ...(work.groupedBy ? [['Grouped by', work.groupedBy] as [string, string]] : []),
    ...(work.timeGrain ? [['Time grain', work.timeGrain] as [string, string]] : []),
    ['Filters', work.filters.length ? work.filters.join('; ') : 'None'],
    ['Date range', work.dateRange],
    ...(work.snapshotFrequency ? [['Snapshot frequency', work.snapshotFrequency] as [string, string]] : []),
    ['Rows', work.rowCount.toLocaleString()],
    ['Data as of', formatEstDateTime(work.dataAsOf) || 'Not available'],
  ];
  return (
    <details style={{ marginTop: '12px', border: '1px solid #e2e8f0', borderRadius: '10px', background: '#f8fafc' }}>
      <summary style={{ cursor: 'pointer', padding: '10px 12px', fontSize: '12px', fontWeight: 800, color: '#334155' }}>Show your work</summary>
      <div style={{ padding: '0 12px 12px', display: 'grid', gridTemplateColumns: '140px minmax(0, 1fr)', rowGap: '6px', columnGap: '10px', fontSize: '12px' }}>
        {rows.map(([label, value]) => (
          <React.Fragment key={label}>
            <div style={{ color: '#64748b', fontWeight: 700 }}>{label}</div>
            <div style={{ color: '#1e293b' }}>{value}</div>
          </React.Fragment>
        ))}
        {work.warnings.length > 0 && (
          <>
            <div style={{ color: '#9a3412', fontWeight: 700 }}>Notes</div>
            <div style={{ color: '#9a3412' }}>{work.warnings.join(' ')}</div>
          </>
        )}
      </div>
      <div style={{ padding: '0 12px 12px', fontSize: '11px', color: '#64748b' }}>
        The AI chose the dataset, fields, and filters from the catalog. Every number was calculated by Corelytics from your data; no data was sent to the AI.
      </div>
    </details>
  );
}

export default function InsightsAsk({
  companyId,
  currency,
  locale,
  savedReports,
  editingReport,
  onSaved,
  onOpenReport,
}: {
  companyId: string;
  currency: string;
  locale?: string;
  savedReports: SavedCustomReport[];
  editingReport: SavedCustomReport | null;
  onSaved: (report: SavedCustomReport) => void;
  onOpenReport: (report: SavedCustomReport) => void;
}) {
  const [thread, setThread] = useState<ThreadItem[]>([]);
  const [chartType, setChartType] = useState<string | null>(() => {
    const saved = String(editingReport?.config?.chartType || '').replace('-', '_');
    return CHART_TYPES.some((type) => type.id === saved) ? saved : null;
  });
  const [input, setInput] = useState(() => (editingReport && !editingReport.config?.insightSpec ? requestText(editingReport.config) : ''));
  const [isAsking, setIsAsking] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [titleDraft, setTitleDraft] = useState('');
  const [editTarget, setEditTarget] = useState<SavedCustomReport | null>(editingReport);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const answers = thread.filter((item): item is Extract<ThreadItem, { role: 'answer' }> => item.role === 'answer');
  const latestAnswer = answers[answers.length - 1]?.answer || null;
  const baseSpec = latestAnswer?.spec || editTarget?.config?.insightSpec || null;

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/corelytics-insights/ask?companyId=${encodeURIComponent(companyId)}`, { cache: 'no-store' })
      .then((response) => response.json())
      .then((data) => {
        if (!cancelled) setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [thread.length]);

  const ask = async (questionText: string) => {
    const question = questionText.trim();
    if (!question || isAsking) return;
    const history = thread.filter((item): item is Extract<ThreadItem, { role: 'user' }> => item.role === 'user').map((item) => item.text);
    setThread((prev) => [...prev, { id: newId(), role: 'user', text: question }]);
    setInput('');
    setIsAsking(true);
    try {
      const response = await fetch('/api/corelytics-insights/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          question,
          history,
          previousSpec: baseSpec,
          preferredChartType: baseSpec ? null : chartType,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'Something went wrong building that chart. Please try again.');
      if (data?.status === 'ok') {
        setTitleDraft(String(data.reportConfig?.title || data.spec?.title || ''));
        setThread((prev) => [...prev, { id: newId(), role: 'answer', answer: data as AskAnswer }]);
      } else {
        setThread((prev) => [...prev, { id: newId(), role: 'message', text: String(data?.message || 'Try rephrasing the question.'), tone: 'info' }]);
      }
    } catch (error: any) {
      setThread((prev) => [...prev, { id: newId(), role: 'message', text: error?.message || 'Something went wrong building that chart.', tone: 'error' }]);
    } finally {
      setIsAsking(false);
    }
  };

  const runQuery = async (spec: any, title?: string) => {
    if (isAsking) return;
    setIsAsking(true);
    try {
      const response = await fetch('/api/corelytics-insights/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, spec }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.status !== 'ok') throw new Error(data?.error || 'That query could not run. Check the fields and filters, then try again.');
      setTitleDraft((current) => title || current || String(data.reportConfig?.title || data.spec?.title || ''));
      setThread((prev) => [...prev, { id: newId(), role: 'answer', answer: data as AskAnswer }]);
    } catch (error: any) {
      setThread((prev) => [...prev, { id: newId(), role: 'message', text: error?.message || 'That query could not run.', tone: 'error' }]);
    } finally {
      setIsAsking(false);
    }
  };

  const loadedEditRef = useRef(false);
  useEffect(() => {
    if (loadedEditRef.current || !editingReport?.config?.insightSpec) return;
    loadedEditRef.current = true;
    void runQuery(editingReport.config.insightSpec, editingReport.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chooseChartType = (type: (typeof CHART_TYPES)[number] | null) => {
    setChartType(type?.id || null);
    if (type && latestAnswer && !isAsking) void ask(`Show this as a ${type.label.toLowerCase()}.`);
  };
  const activeChartType = latestAnswer ? latestAnswer.spec?.visualization?.type || null : chartType;

  const startOver = () => {
    setThread([]);
    setInput('');
    setTitleDraft('');
    setEditTarget(null);
  };

  const save = async () => {
    if (!latestAnswer || isSaving) return;
    const reportConfig = {
      ...latestAnswer.reportConfig,
      title: titleDraft.trim() || latestAnswer.reportConfig.title,
      ...(latestAnswer.explanation ? { insightExplanation: latestAnswer.explanation } : {}),
    };
    const dataKey = specDataKey(latestAnswer.spec);
    const duplicate = savedReports.find((report) => (
      report.id !== editTarget?.id && dataKey && specDataKey(report.config?.insightSpec) === dataKey
    ));
    if (duplicate) {
      const openExisting = window.confirm(`You already have "${duplicate.title}" in your Library with the same data. Click OK to open it, or Cancel to save this as a new report anyway.`);
      if (openExisting) {
        onOpenReport(duplicate);
        return;
      }
    }
    setIsSaving(true);
    try {
      const response = await fetch('/api/custom-reports', {
        method: editTarget ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          reportId: editTarget?.id,
          reportConfig,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.report) throw new Error(data?.error || 'Failed to save report');
      onSaved(data.report as SavedCustomReport);
    } catch (error: any) {
      setThread((prev) => [...prev, { id: newId(), role: 'message', text: error?.message || 'Failed to save report', tone: 'error' }]);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div>
      {editTarget && (
        <div style={{ marginBottom: '12px', padding: '10px 12px', borderRadius: '8px', background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e3a8a', fontSize: '13px' }}>
          {editTarget.config?.insightSpec
            ? <>Editing <strong>{editTarget.title}</strong>. Change the query under the chart, or describe what to change below, for example &ldquo;last 6 months only&rdquo; or &ldquo;top 5&rdquo;.</>
            : <>Editing <strong>{editTarget.title}</strong>. It was made with the earlier report builder, so ask for it again below to rebuild it.</>}
        </div>
      )}

      {thread.length === 0 && !editTarget && (
        <div style={{ marginBottom: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px', flexWrap: 'wrap', marginBottom: '4px' }}>
            <h2 style={{ fontSize: '18px', margin: 0, color: '#1e293b' }}>Ask about your data</h2>
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#475569' }}>
              Create, save, and find charts and tables from your financial and operational data.
            </span>
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '10px' }}>
            Ask a question in plain language. Corelytics picks the data, builds the chart, and shows how every number was calculated.
          </div>
          {suggestions.length > 0 && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'nowrap', overflowX: 'auto' }}>
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void ask(suggestion)}
                  disabled={isAsking}
                  style={{ flexShrink: 0, whiteSpace: 'nowrap', border: '1px solid #cbd5e1', borderRadius: '999px', background: '#f8fafc', color: '#334155', padding: '6px 12px', fontSize: '12px', fontWeight: 700, cursor: isAsking ? 'not-allowed' : 'pointer' }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {thread.map((item) => {
          if (item.role === 'user') {
            return (
              <div key={item.id} style={{ alignSelf: 'flex-end', maxWidth: '80%', padding: '10px 12px', borderRadius: '12px', background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e293b', fontSize: '13px' }}>
                {item.text}
              </div>
            );
          }
          if (item.role === 'message') {
            return (
              <div
                key={item.id}
                style={item.tone === 'error'
                  ? { padding: '10px 12px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '13px', fontWeight: 700 }
                  : { padding: '10px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0', color: '#334155', fontSize: '13px' }}
              >
                {item.text}
              </div>
            );
          }
          const { answer } = item;
          const isLatest = answer === latestAnswer;
          const preview = answer.preview || {};
          if (!isLatest) {
            return (
              <div key={item.id} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden', background: '#fff' }}>
                <div style={{ padding: '8px 12px', fontSize: '12px', color: '#64748b' }}>{answer.summary}</div>
                <div style={{ height: '120px', padding: '6px', boxSizing: 'border-box', background: '#f8fafc' }}>
                <CustomReportPreview config={answer.reportConfig} rows={preview.rows || []} tableRows={preview.tableRows || []} tableColumns={preview.tableColumns || []} currency={currency} locale={locale} compact emptyMessage={preview.warnings?.[0]} />
                </div>
              </div>
            );
          }
          return (
            <div key={item.id} style={{ border: '1px solid #cbd5e1', borderRadius: '12px', overflow: 'hidden' }}>
              <div style={{ padding: '12px 14px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                  <div style={{ minWidth: '260px', flex: '1 1 360px' }}>
                    <label style={sectionLabelStyle}>Report Name</label>
                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(event) => setTitleDraft(event.target.value)}
                      placeholder="Report name"
                      style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 10px', fontSize: '15px', fontWeight: 800, color: '#1e293b', background: '#fff' }}
                    />
                    <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                      Type: {String(answer.reportConfig?.chartType || '').replace('_', ' ')} | Source: {answer.showYourWork.dataset}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={save}
                    disabled={isSaving}
                    style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid #1F70C1', background: isSaving ? '#dbeafe' : '#eff6ff', color: '#1F70C1', fontSize: '12px', fontWeight: 800, cursor: isSaving ? 'not-allowed' : 'pointer' }}
                  >
                    {isSaving ? 'Saving...' : editTarget ? 'Update Saved Report' : 'Save Report'}
                  </button>
                </div>
              </div>
              <div style={{ padding: '14px' }}>
                <div style={{ fontSize: '13px', color: '#475569' }}>{answer.summary}</div>
                <CustomReportPreview config={answer.reportConfig} rows={preview.rows || []} tableRows={preview.tableRows || []} tableColumns={preview.tableColumns || []} currency={currency} locale={locale} emptyMessage={preview.warnings?.[0]} />
                {answer.queryFields && (
                  <InsightsQueryEditor
                    spec={answer.spec}
                    fields={answer.queryFields}
                    datasetLabel={answer.showYourWork.dataset}
                    busy={isAsking}
                    defaultOpen={Boolean(editTarget)}
                    onRun={(spec) => void runQuery(spec)}
                  />
                )}
                <InsightsExplanation
                  companyId={companyId}
                  spec={answer.spec}
                  explanation={answer.explanation || null}
                  dataAsOf={preview.dataAsOf || null}
                  onExplained={(explanation) => setThread((prev) => prev.map((entry) => (
                    entry.id === item.id && entry.role === 'answer' ? { ...entry, answer: { ...entry.answer, explanation } } : entry
                  )))}
                />
                <ShowYourWorkPanel work={answer.showYourWork} />
              </div>
            </div>
          );
        })}
        {isAsking && (
          <div style={{ padding: '10px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px dashed #cbd5e1', color: '#64748b', fontSize: '13px' }}>
            Building your chart...
          </div>
        )}
        <div ref={threadEndRef} />
      </div>

      <div style={{ marginTop: '16px' }}>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
          <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase', marginRight: '4px' }}>Chart Type</span>
          {!latestAnswer && (
            <button type="button" onClick={() => chooseChartType(null)} disabled={isAsking} style={chartTypeButtonStyle(activeChartType === null, isAsking)}>
              Auto
            </button>
          )}
          {CHART_TYPES.map((type) => (
            <button
              key={type.id}
              type="button"
              title={type.description}
              onClick={() => chooseChartType(type)}
              disabled={isAsking}
              style={chartTypeButtonStyle(activeChartType === type.id, isAsking)}
            >
              {type.label}
            </button>
          ))}
        </div>
        <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
          {latestAnswer || (editTarget?.config?.insightSpec) ? 'Refine this chart' : 'Your question'}
        </label>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void ask(input);
            }
          }}
          placeholder={latestAnswer ? 'Example: Make it a bar chart and show the last 6 months only.' : 'Example: Revenue and gross profit by month for the last 12 months.'}
          rows={3}
          style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px', fontSize: '13px', color: '#1e293b', minHeight: '82px', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', gap: '10px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => void ask(input)}
            disabled={isAsking || !input.trim()}
            style={{ padding: '10px 14px', border: 'none', borderRadius: '8px', background: isAsking || !input.trim() ? '#94a3b8' : '#1F70C1', color: 'white', fontSize: '13px', fontWeight: 700, cursor: isAsking || !input.trim() ? 'not-allowed' : 'pointer' }}
          >
            {isAsking ? 'Building...' : 'Ask'}
          </button>
          {(thread.length > 0 || editTarget) && (
            <button
              type="button"
              onClick={startOver}
              disabled={isAsking}
              style={{ padding: '10px 14px', border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', fontSize: '13px', fontWeight: 700, cursor: isAsking ? 'not-allowed' : 'pointer' }}
            >
              New Question
            </button>
          )}
          <span style={{ fontSize: '12px', color: '#64748b' }}>
            The AI sees field names only, never your data.
          </span>
        </div>
      </div>
    </div>
  );
}
