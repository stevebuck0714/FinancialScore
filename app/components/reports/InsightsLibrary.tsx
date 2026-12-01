'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatEstDateLabel, formatEstDateTime } from '@/lib/time/eastern';
import CustomReportPreview from './CustomReportPreview';

export type SavedCustomReport = {
  id: string;
  title: string;
  description?: string | null;
  chartType?: string | null;
  dataSource?: string | null;
  datasetLabel?: string | null;
  config: any;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: {
    name?: string | null;
    email?: string | null;
  } | null;
};

type SortKey = 'updated' | 'created' | 'name';

type Thumbnail = {
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  rows: any[];
  tableRows: any[];
  tableColumns: any[];
  dataAsOf: string | null;
};

const SORT_OPTIONS: Array<{ id: SortKey; label: string }> = [
  { id: 'updated', label: 'Recently updated' },
  { id: 'created', label: 'Recently created' },
  { id: 'name', label: 'Name (A–Z)' },
];

const controlStyle: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '8px',
  padding: '7px 10px',
  fontSize: '12px',
  color: '#1e293b',
  background: '#fff',
};

const controlLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '11px',
  color: '#64748b',
  fontWeight: 800,
  textTransform: 'uppercase',
  marginBottom: '4px',
};

function chartTypeLabel(report: SavedCustomReport): string {
  return String(report.chartType || report.config?.chartType || 'report').replace('_', ' ');
}

function createdByLabel(report: SavedCustomReport) {
  return report.createdBy?.name || report.createdBy?.email || 'Unknown';
}

function reportRequest(report: SavedCustomReport): string {
  const config = report.config || {};
  return String(config.sourcePrompt || config.aiReportRequest || config.userPrompt || config.prompt || '');
}

function timeValue(value?: string): number {
  const parsed = value ? new Date(value).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function LibraryCardThumbnail({
  report,
  companyId,
  currency,
  locale,
  onDataAsOf,
}: {
  report: SavedCustomReport;
  companyId: string;
  currency: string;
  locale?: string;
  onDataAsOf: (dataAsOf: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [thumbnail, setThumbnail] = useState<Thumbnail>({ status: 'loading', rows: [], tableRows: [], tableColumns: [], dataAsOf: null });

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setIsVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    fetch('/api/custom-reports/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, reportConfig: report.config || {}, previewMode: 'thumbnail' }),
    })
      .then((response) => response.json().then((data) => ({ ok: response.ok, data })))
      .then(({ ok, data }) => {
        if (cancelled) return;
        const dataAsOf = typeof data?.dataAsOf === 'string' ? data.dataAsOf : null;
        onDataAsOf(dataAsOf);
        if (!ok || data?.previewError) {
          setThumbnail({ status: 'error', rows: [], tableRows: [], tableColumns: [], dataAsOf });
          return;
        }
        setThumbnail({
          status: data?.thumbnailUnavailable ? 'unavailable' : 'ready',
          rows: Array.isArray(data?.rows) ? data.rows : [],
          tableRows: Array.isArray(data?.tableRows) ? data.tableRows : [],
          tableColumns: Array.isArray(data?.tableColumns) ? data.tableColumns : [],
          dataAsOf,
        });
      })
      .catch(() => {
        if (!cancelled) setThumbnail({ status: 'error', rows: [], tableRows: [], tableColumns: [], dataAsOf: null });
      });
    return () => {
      cancelled = true;
    };
  }, [isVisible, companyId, report.config, onDataAsOf]);

  const placeholder = (text: string) => (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '12px', textAlign: 'center', padding: '0 12px' }}>
      {text}
    </div>
  );

  return (
    <div ref={containerRef} style={{ height: '150px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', padding: '8px', boxSizing: 'border-box', overflow: 'hidden' }}>
      {thumbnail.status === 'loading' && placeholder('Loading preview...')}
      {thumbnail.status === 'unavailable' && placeholder('Open to view this report')}
      {thumbnail.status === 'error' && placeholder('Preview unavailable')}
      {thumbnail.status === 'ready' && (
        <CustomReportPreview
          config={report.config}
          rows={thumbnail.rows}
          tableRows={thumbnail.tableRows}
          tableColumns={thumbnail.tableColumns}
          currency={currency}
          locale={locale}
          compact
        />
      )}
    </div>
  );
}

export default function InsightsLibrary({
  companyId,
  reports,
  isLoading,
  error,
  selectedReportId,
  currency,
  locale,
  onRefresh,
  onOpen,
  onRename,
  onDelete,
}: {
  companyId: string;
  reports: SavedCustomReport[];
  isLoading: boolean;
  error: string;
  selectedReportId: string | null;
  currency: string;
  locale?: string;
  onRefresh: () => void;
  onOpen: (report: SavedCustomReport) => void;
  onRename: (report: SavedCustomReport) => void;
  onDelete: (report: SavedCustomReport) => void;
}) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('updated');
  const [dataAsOfById, setDataAsOfById] = useState<Record<string, string | null>>({});

  const dataAsOfHandlers = useMemo(() => {
    const handlers: Record<string, (dataAsOf: string | null) => void> = {};
    reports.forEach((report) => {
      handlers[report.id] = (dataAsOf) => setDataAsOfById((prev) => (
        prev[report.id] === dataAsOf ? prev : { ...prev, [report.id]: dataAsOf }
      ));
    });
    return handlers;
  }, [reports]);

  const typeOptions = useMemo(
    () => Array.from(new Set(reports.map(chartTypeLabel))).sort(),
    [reports]
  );
  const sourceOptions = useMemo(
    () => Array.from(new Set(reports.map((report) => report.datasetLabel || 'Financials'))).sort(),
    [reports]
  );

  const visibleReports = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = reports.filter((report) => {
      if (typeFilter !== 'all' && chartTypeLabel(report) !== typeFilter) return false;
      if (sourceFilter !== 'all' && (report.datasetLabel || 'Financials') !== sourceFilter) return false;
      if (!query) return true;
      return [report.title, report.description, reportRequest(report), report.datasetLabel]
        .some((value) => String(value || '').toLowerCase().includes(query));
    });
    return filtered.sort((a, b) => {
      if (sortKey === 'name') return String(a.title || '').localeCompare(String(b.title || ''));
      if (sortKey === 'created') return timeValue(b.createdAt) - timeValue(a.createdAt);
      return timeValue(b.updatedAt) - timeValue(a.updatedAt);
    });
  }, [reports, search, typeFilter, sourceFilter, sortKey]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
        <div>
          <h2 style={{ fontSize: '18px', margin: 0, color: '#1e293b' }}>Library</h2>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>Open a saved report to refresh it with current data.</div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          style={{
            border: '1px solid #cbd5e1',
            borderRadius: '8px',
            background: '#fff',
            color: '#475569',
            padding: '7px 10px',
            fontSize: '12px',
            fontWeight: 700,
            cursor: isLoading ? 'not-allowed' : 'pointer',
          }}
        >
          Refresh
        </button>
      </div>

      {reports.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 2fr) repeat(3, minmax(140px, 1fr))', gap: '10px', marginBottom: '14px' }}>
          <label>
            <span style={controlLabelStyle}>Search</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Title, description, or request"
              style={{ ...controlStyle, width: '100%', boxSizing: 'border-box' }}
            />
          </label>
          <label>
            <span style={controlLabelStyle}>Type</span>
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} style={{ ...controlStyle, width: '100%', textTransform: 'capitalize' }}>
              <option value="all">All types</option>
              {typeOptions.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </label>
          <label>
            <span style={controlLabelStyle}>Data Source</span>
            <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} style={{ ...controlStyle, width: '100%' }}>
              <option value="all">All data sources</option>
              {sourceOptions.map((source) => <option key={source} value={source}>{source}</option>)}
            </select>
          </label>
          <label>
            <span style={controlLabelStyle}>Sort</span>
            <select value={sortKey} onChange={(event) => setSortKey(event.target.value as SortKey)} style={{ ...controlStyle, width: '100%' }}>
              {SORT_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: '10px', padding: '8px 10px', borderRadius: '8px', background: '#fef2f2', color: '#991b1b', fontSize: '12px', fontWeight: 700 }}>
          {error}
        </div>
      )}
      {isLoading && reports.length === 0 && (
        <div style={{ color: '#64748b', fontSize: '13px' }}>Loading saved reports...</div>
      )}
      {!isLoading && reports.length === 0 && !error && (
        <div style={{ color: '#64748b', fontSize: '13px', lineHeight: 1.4, padding: '18px', border: '1px dashed #cbd5e1', borderRadius: '12px', background: '#f8fafc' }}>
          No saved reports yet. Generate a report, then save it here.
        </div>
      )}
      {reports.length > 0 && visibleReports.length === 0 && (
        <div style={{ color: '#64748b', fontSize: '13px', padding: '18px', border: '1px dashed #cbd5e1', borderRadius: '12px', background: '#f8fafc' }}>
          No saved reports match these filters.
        </div>
      )}

      {visibleReports.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '14px' }}>
          {visibleReports.map((report) => {
            const dataAsOf = dataAsOfById[report.id];
            return (
              <div
                key={report.id}
                style={{
                  border: selectedReportId === report.id ? '2px solid #1F70C1' : '1px solid #e2e8f0',
                  borderRadius: '12px',
                  overflow: 'hidden',
                  background: '#fff',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <LibraryCardThumbnail
                  report={report}
                  companyId={companyId}
                  currency={currency}
                  locale={locale}
                  onDataAsOf={dataAsOfHandlers[report.id]}
                />
                <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                  <button
                    type="button"
                    onClick={() => onOpen(report)}
                    style={{ textAlign: 'left', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: '14px', fontWeight: 800, color: '#1e293b', lineHeight: 1.3 }}
                  >
                    {report.title || 'Custom Report'}
                  </button>
                  <div style={{ fontSize: '11px', color: '#64748b', textTransform: 'capitalize' }}>
                    {chartTypeLabel(report)} · {report.datasetLabel || 'Financials'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#475569', fontWeight: 700 }}>
                    Data as of {dataAsOf === undefined ? '…' : (formatEstDateTime(dataAsOf) || 'Not available')}
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Created {formatEstDateLabel(report.createdAt) || 'Not available'} by {createdByLabel(report)}
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: 'auto', paddingTop: '6px' }}>
                    <button type="button" onClick={() => onOpen(report)} style={{ border: '1px solid #1F70C1', borderRadius: '7px', background: '#eff6ff', color: '#1F70C1', padding: '5px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>
                      Open
                    </button>
                    <button type="button" onClick={() => onRename(report)} style={{ border: '1px solid #cbd5e1', borderRadius: '7px', background: '#fff', color: '#475569', padding: '5px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>
                      Rename
                    </button>
                    <button type="button" onClick={() => onDelete(report)} style={{ border: '1px solid #fecaca', borderRadius: '7px', background: '#fff', color: '#b91c1c', padding: '5px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
