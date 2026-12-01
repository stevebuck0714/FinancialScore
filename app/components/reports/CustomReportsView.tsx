'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useCompanyMoneyFormatter } from '@/app/hooks/useCompanyMoneyFormatter';
import PageCurrencyBadge from '../PageCurrencyBadge';
import { formatEstDateTime } from '@/lib/time/eastern';
import CustomReportPreview, { formatDate } from './CustomReportPreview';
import InsightsLibrary, { type SavedCustomReport } from './InsightsLibrary';
import InsightsAsk, { type InsightsAskHandle } from './InsightsAsk';
import InsightsDashboards from './InsightsDashboards';
import PinToDashboard from './PinToDashboard';
import { fetchDashboards, type DashboardSummary } from './dashboardsApi';

type ReportType = 'line' | 'multi_line' | 'bar' | 'grouped_bar' | 'stacked_bar' | 'combo' | 'table' | 'pie';

interface CustomReportsViewProps {
  selectedCompanyId: string;
  companyName?: string;
  industrySectorCategory?: string | null;
}

const reportTypes: Array<{ id: ReportType; label: string; description: string }> = [
  { id: 'line', label: 'Line Chart', description: 'Trend metrics over time.' },
  { id: 'multi_line', label: 'Multi-Line Chart', description: 'Compare two or more trends on one chart.' },
  { id: 'bar', label: 'Bar Chart', description: 'Compare categories, periods, or accounts.' },
  { id: 'grouped_bar', label: 'Grouped Bar', description: 'Show side-by-side bars by period.' },
  { id: 'stacked_bar', label: 'Stacked Bar', description: 'Show multiple components stacked by period.' },
  { id: 'combo', label: 'Combo Chart', description: 'Mix bars and lines with optional dual axes.' },
  { id: 'table', label: 'Table', description: 'Detailed rows for review and export.' },
  { id: 'pie', label: 'Pie Chart', description: 'Show proportional mix for one period.' },
];

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function slugify(value: string) {
  return String(value || 'custom-report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'custom-report';
}

async function readJsonResponse(response: Response, fallbackMessage: string) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const readableText = text
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    throw new Error(readableText || fallbackMessage);
  }
}

export default function CustomReportsView({ selectedCompanyId }: CustomReportsViewProps) {
  const money = useCompanyMoneyFormatter(selectedCompanyId);
  const reportOutputRef = useRef<HTMLDivElement | null>(null);
  const askRef = useRef<InsightsAskHandle | null>(null);
  const [selectedReportType, setSelectedReportType] = useState<ReportType | null>(null);
  const [askSessionKey, setAskSessionKey] = useState(0);
  const [editingReport, setEditingReport] = useState<SavedCustomReport | null>(null);
  const [generatedConfig, setGeneratedConfig] = useState<any | null>(null);
  const [previewRows, setPreviewRows] = useState<any[]>([]);
  const [previewTableRows, setPreviewTableRows] = useState<any[]>([]);
  const [previewTableColumns, setPreviewTableColumns] = useState<any[]>([]);
  const [previewDataAsOf, setPreviewDataAsOf] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [savedReports, setSavedReports] = useState<SavedCustomReport[]>([]);
  const [savedReportsError, setSavedReportsError] = useState('');
  const [isLoadingSavedReports, setIsLoadingSavedReports] = useState(false);
  const [selectedSavedReportId, setSelectedSavedReportId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'builder' | 'saved' | 'dashboards' | 'view'>('builder');
  const [dashboards, setDashboards] = useState<DashboardSummary[]>([]);
  const [dashboardsError, setDashboardsError] = useState('');
  const [dashboardsCompanyId, setDashboardsCompanyId] = useState<string | null>(null);
  const [selectedDashboardId, setSelectedDashboardId] = useState<string | null>(null);
  const selectedSavedReport = selectedSavedReportId
    ? savedReports.find((report) => report.id === selectedSavedReportId) || null
    : null;

  const loadSavedReports = useCallback(async () => {
    if (!selectedCompanyId) return;
    setSavedReportsError('');
    setIsLoadingSavedReports(true);
    try {
      const response = await fetch(`/api/custom-reports?companyId=${encodeURIComponent(selectedCompanyId)}`, {
        cache: 'no-store',
      });
      const data = await readJsonResponse(response, 'Failed to load saved reports');
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to load saved reports');
      }
      setSavedReports(Array.isArray(data?.reports) ? data.reports : []);
    } catch (error: any) {
      setSavedReportsError(error?.message || 'Failed to load saved reports');
    } finally {
      setIsLoadingSavedReports(false);
    }
  }, [selectedCompanyId]);

  const applyDashboardsResult = useCallback((companyId: string, result: { dashboards: DashboardSummary[] } | Error) => {
    setDashboards(result instanceof Error ? [] : result.dashboards);
    setDashboardsError(result instanceof Error ? result.message || 'Failed to load dashboards' : '');
    setDashboardsCompanyId(companyId);
  }, []);

  const loadDashboards = useCallback(async () => {
    if (!selectedCompanyId) return;
    const result = await fetchDashboards(selectedCompanyId).catch((error: Error) => error);
    applyDashboardsResult(selectedCompanyId, result);
  }, [applyDashboardsResult, selectedCompanyId]);
  const isLoadingDashboards = dashboardsCompanyId !== selectedCompanyId;

  useEffect(() => {
    if (!selectedCompanyId) return;
    let cancelled = false;
    fetchDashboards(selectedCompanyId)
      .catch((error: Error) => error)
      .then((result) => {
        if (!cancelled) applyDashboardsResult(selectedCompanyId, result);
      });
    return () => {
      cancelled = true;
    };
  }, [applyDashboardsResult, selectedCompanyId]);

  useEffect(() => {
    setGeneratedConfig(null);
    setEditingReport(null);
    setAskSessionKey((key) => key + 1);
    setPreviewRows([]);
    setPreviewTableRows([]);
    setPreviewTableColumns([]);
    setPreviewError('');
    setSelectedSavedReportId(null);
    void loadSavedReports();
  }, [loadSavedReports, selectedCompanyId]);

  const loadPreview = async (reportConfig: any) => {
    setPreviewError('');
    setPreviewRows([]);
    setPreviewTableRows([]);
    setPreviewTableColumns([]);
    setPreviewDataAsOf(null);
    try {
      const response = await fetch('/api/custom-reports/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          reportConfig,
        }),
      });
      const data = await readJsonResponse(response, 'Failed to build report preview');
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to build report preview');
      }
      setPreviewRows(Array.isArray(data?.rows) ? data.rows : []);
      setPreviewTableRows(Array.isArray(data?.tableRows) ? data.tableRows : []);
      setPreviewTableColumns(Array.isArray(data?.tableColumns) ? data.tableColumns : []);
      setPreviewDataAsOf(typeof data?.dataAsOf === 'string' ? data.dataAsOf : null);
      if (data?.previewError) {
        setPreviewError(String(data.previewError));
      }
    } catch (error: any) {
      setPreviewError(error?.message || 'Failed to build report preview');
    }
  };

  const openSavedReport = async (report: SavedCustomReport) => {
    const config = report.config || {};
    setGeneratedConfig(config);
    setSelectedSavedReportId(report.id);
    setActiveTab('view');
    const chartType = String(config?.chartType || report.chartType || '').replace('-', '_') as ReportType;
    if (reportTypes.some((type) => type.id === chartType)) {
      setSelectedReportType(chartType);
    }
    await loadPreview(config);
  };

  const startAskSession = (report: SavedCustomReport | null) => {
    setEditingReport(report);
    setAskSessionKey((key) => key + 1);
    if (!report) {
      setGeneratedConfig(null);
      setPreviewRows([]);
      setPreviewTableRows([]);
      setPreviewTableColumns([]);
      setPreviewError('');
      setSelectedSavedReportId(null);
      setSelectedReportType(null);
    }
    setActiveTab('builder');
  };

  const handleAskSaved = async (report: SavedCustomReport) => {
    setEditingReport(null);
    setAskSessionKey((key) => key + 1);
    await loadSavedReports();
    await openSavedReport(report);
  };

  const selectReportType = (type: (typeof reportTypes)[number]) => {
    setSelectedReportType(type.id);
    if (activeTab === 'builder') askRef.current?.refineChartType(type.label);
  };

  const duplicateSavedReport = async (report: SavedCustomReport) => {
    const config = {
      ...(report.config || {}),
      title: `Copy of ${report.title || report.config?.title || 'Custom Report'}`.slice(0, 120),
    };
    setSavedReportsError('');
    try {
      const response = await fetch('/api/custom-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          reportConfig: config,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to duplicate report');
      }
      await loadSavedReports();
      if (data?.report) {
        await openSavedReport(data.report);
      }
    } catch (error: any) {
      setSavedReportsError(error?.message || 'Failed to duplicate report');
    }
  };

  const exportReportCsv = () => {
    if (!generatedConfig) return;
    if (String(generatedConfig.chartType || '').toLowerCase() === 'table' && previewTableRows.length > 0 && previewTableColumns.length > 0) {
      const lines = [
        previewTableColumns.map((column: any) => column.label || column.key),
        ...previewTableRows.map((row: any) => previewTableColumns.map((column: any) => (
          column.type === 'metric' ? row?.values?.[column.key] : row?.[column.key]
        ) ?? '')),
      ];
      const csv = lines
        .map((line) => line.map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`).join(','))
        .join('\n');
      downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${slugify(generatedConfig.title)}.csv`);
      return;
    }

    const series = Array.isArray(generatedConfig?.series) ? generatedConfig.series : [];
    const isDimensionRows = previewRows.some((row) => row?.name || row?.dimension);
    const headers = [isDimensionRows ? 'Category' : 'Month', ...series.map((item: any) => item.label || item.field)];
    const lines = [
      headers,
      ...previewRows.map((row) => [
        isDimensionRows ? (row.name || row.dimension || '') : (row.month || row.monthDate || ''),
        ...series.map((item: any) => String(row?.value ?? row?.values?.[item.field] ?? '')),
      ]),
    ];
    const csv = lines
      .map((line) => line.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${slugify(generatedConfig.title)}.csv`);
  };

  const exportReportPng = async () => {
    const svg = reportOutputRef.current?.querySelector('svg');
    if (!svg || !generatedConfig) {
      window.alert('PNG export is available for chart reports. Use CSV export for table reports.');
      return;
    }

    const serializer = new XMLSerializer();
    const svgText = serializer.serializeToString(svg);
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1200, image.width || 1200);
      canvas.height = Math.max(700, image.height || 700);
      const context = canvas.getContext('2d');
      if (!context) {
        URL.revokeObjectURL(url);
        return;
      }
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(url);
        if (blob) downloadBlob(blob, `${slugify(generatedConfig.title)}.png`);
      }, 'image/png');
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      window.alert('PNG export failed for this chart.');
    };
    image.src = url;
  };

  const exportReportPdf = () => {
    window.print();
  };

  const renameSavedReport = async (report: SavedCustomReport) => {
    const nextTitle = window.prompt('Rename report', report.title || 'Custom Report');
    if (!nextTitle || nextTitle.trim() === report.title) return;
    setSavedReportsError('');
    try {
      const response = await fetch('/api/custom-reports', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          reportId: report.id,
          title: nextTitle.trim(),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to rename report');
      }
      if (selectedSavedReportId === report.id && generatedConfig) {
        setGeneratedConfig({ ...generatedConfig, title: data?.report?.title || nextTitle.trim() });
      }
      await loadSavedReports();
    } catch (error: any) {
      setSavedReportsError(error?.message || 'Failed to rename report');
    }
  };

  const deleteSavedReport = async (report: SavedCustomReport) => {
    const pinnedOn = dashboards.filter((dashboard) => dashboard.widgets.some((widget) => widget.reportId === report.id)).length;
    const pinnedNote = pinnedOn > 0 ? ` It will also be removed from ${pinnedOn} dashboard${pinnedOn === 1 ? '' : 's'}.` : '';
    if (!window.confirm(`Delete "${report.title || 'this report'}"?${pinnedNote}`)) return;
    setSavedReportsError('');
    try {
      const response = await fetch(`/api/custom-reports?companyId=${encodeURIComponent(selectedCompanyId)}&reportId=${encodeURIComponent(report.id)}`, {
        method: 'DELETE',
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to delete report');
      }
      if (selectedSavedReportId === report.id) {
        setSelectedSavedReportId(null);
        setGeneratedConfig(null);
        setPreviewRows([]);
        setPreviewTableRows([]);
        setPreviewTableColumns([]);
      }
      await Promise.all([loadSavedReports(), loadDashboards()]);
    } catch (error: any) {
      setSavedReportsError(error?.message || 'Failed to delete report');
    }
  };

  return (
    <div style={{ maxWidth: '1400px', margin: '0 auto', padding: '24px 32px 48px' }}>
      <style jsx global>{`
        @media print {
          body * {
            visibility: hidden !important;
          }

          .custom-report-print-area,
          .custom-report-print-area * {
            visibility: visible !important;
          }

          .custom-report-print-area {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 100% !important;
            max-width: none !important;
            margin: 0 !important;
            padding: 0.25in !important;
            border: none !important;
            box-shadow: none !important;
            background: #fff !important;
          }

          .custom-report-no-print {
            display: none !important;
          }
        }
      `}</style>
      <div style={{ marginBottom: '20px', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '18px', fontWeight: 800, color: '#1F70C1', textTransform: 'uppercase', letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>
            Corelytics Insights
          </div>
          <p style={{ fontSize: '16px', fontWeight: 700, color: '#475569', margin: '8px 0 0', lineHeight: 1.45 }}>
            Create, save, and find charts and tables from your financial and operational data.
          </p>
        </div>
        <PageCurrencyBadge currency={money.currency} locale={money.locale} baseCurrency={money.baseCurrency} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 0.42fr) minmax(0, 1.65fr)', gap: '18px' }}>
        <section style={{ gridColumn: 2, background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '20px', boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)' }}>
          <div className="custom-report-no-print" style={{ display: 'flex', gap: '8px', marginBottom: '16px', borderBottom: '1px solid #e2e8f0' }}>
            <button
              type="button"
              onClick={() => startAskSession(null)}
              style={{
                padding: '0 4px 10px',
                border: 'none',
                borderBottom: activeTab === 'builder' ? '3px solid #1F70C1' : '3px solid transparent',
                background: 'transparent',
                color: activeTab === 'builder' ? '#1F70C1' : '#64748b',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Ask
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('saved')}
              style={{
                padding: '0 4px 10px',
                border: 'none',
                borderBottom: activeTab === 'saved' ? '3px solid #1F70C1' : '3px solid transparent',
                background: 'transparent',
                color: activeTab === 'saved' ? '#1F70C1' : '#64748b',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Library
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('dashboards')}
              style={{
                padding: '0 4px 10px',
                border: 'none',
                borderBottom: activeTab === 'dashboards' ? '3px solid #1F70C1' : '3px solid transparent',
                background: 'transparent',
                color: activeTab === 'dashboards' ? '#1F70C1' : '#64748b',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Insight Dashboards
            </button>
            {generatedConfig && (
              <button
                type="button"
                onClick={() => setActiveTab('view')}
                style={{
                  padding: '0 4px 10px',
                  border: 'none',
                  borderBottom: activeTab === 'view' ? '3px solid #1F70C1' : '3px solid transparent',
                  background: 'transparent',
                  color: activeTab === 'view' ? '#1F70C1' : '#64748b',
                  fontSize: '15px',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                View Report
              </button>
            )}
          </div>

          {activeTab === 'builder' && (
            <InsightsAsk
              key={askSessionKey}
              ref={askRef}
              companyId={selectedCompanyId}
              currency={money.currency}
              locale={money.locale}
              savedReports={savedReports}
              editingReport={editingReport}
              preferredChartType={selectedReportType}
              onSaved={handleAskSaved}
              onOpenReport={openSavedReport}
            />
          )}

          {activeTab === 'saved' && (
            <InsightsLibrary
              companyId={selectedCompanyId}
              reports={savedReports}
              isLoading={isLoadingSavedReports}
              error={savedReportsError}
              selectedReportId={selectedSavedReportId}
              currency={money.currency}
              locale={money.locale}
              onRefresh={loadSavedReports}
              onOpen={openSavedReport}
              onRename={renameSavedReport}
              onDelete={deleteSavedReport}
            />
          )}

          {activeTab === 'dashboards' && (
            <InsightsDashboards
              companyId={selectedCompanyId}
              currency={money.currency}
              locale={money.locale}
              reports={savedReports}
              dashboards={dashboards}
              isLoading={isLoadingDashboards}
              loadError={dashboardsError}
              selectedDashboardId={selectedDashboardId}
              onSelectDashboard={setSelectedDashboardId}
              onDashboardsChange={setDashboards}
              onOpenReport={openSavedReport}
            />
          )}

          {activeTab === 'view' && generatedConfig && (
            <>
              <div className="custom-report-no-print" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end', marginBottom: '14px' }}>
                <button
                  type="button"
                  onClick={() => startAskSession(selectedSavedReport)}
                  style={{ border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
                >
                  Edit
                </button>
                {selectedSavedReport && (
                  <button
                    type="button"
                    onClick={() => renameSavedReport(selectedSavedReport)}
                    style={{ border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
                  >
                    Rename
                  </button>
                )}
                {selectedSavedReport && (
                  <button type="button" onClick={() => duplicateSavedReport(selectedSavedReport)} style={{ border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                    Duplicate
                  </button>
                )}
                {selectedSavedReport && (
                  <PinToDashboard
                    companyId={selectedCompanyId}
                    reportId={selectedSavedReport.id}
                    dashboards={dashboards}
                    onDashboardsChange={setDashboards}
                  />
                )}
                <button type="button" onClick={exportReportPdf} style={{ border: '1px solid #1F70C1', borderRadius: '8px', background: '#eff6ff', color: '#1F70C1', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                  Export PDF
                </button>
                <button type="button" onClick={exportReportPng} style={{ border: '1px solid #1F70C1', borderRadius: '8px', background: '#eff6ff', color: '#1F70C1', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                  Export PNG
                </button>
                <button type="button" onClick={exportReportCsv} style={{ border: '1px solid #1F70C1', borderRadius: '8px', background: '#eff6ff', color: '#1F70C1', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                  Export CSV
                </button>
                {selectedSavedReport && (
                  <button type="button" onClick={() => deleteSavedReport(selectedSavedReport)} style={{ border: '1px solid #fecaca', borderRadius: '8px', background: '#fff', color: '#b91c1c', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}>
                    Delete
                  </button>
                )}
              </div>
              <div ref={reportOutputRef} className="custom-report-print-area">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '14px', alignItems: 'flex-start', flexWrap: 'wrap', marginBottom: '16px' }}>
                <div>
                  <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '6px' }}>
                    Corelytics Insights
                  </div>
                  <h2 style={{ fontSize: '24px', color: '#0f172a', margin: '0 0 6px', lineHeight: 1.2 }}>
                    {generatedConfig.title || 'Generated Report'}
                  </h2>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '10px', marginBottom: '16px' }}>
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Date Range</div>
                  <div style={{ fontSize: '13px', color: '#1e293b', fontWeight: 700, marginTop: '4px' }}>
                    {previewRows.length > 0 ? `${previewRows[0]?.month || 'Start'} - ${previewRows[previewRows.length - 1]?.month || 'End'}` : 'No data'}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Generated</div>
                  <div style={{ fontSize: '13px', color: '#1e293b', fontWeight: 700, marginTop: '4px' }}>
                    {formatDate(selectedSavedReport?.createdAt || new Date().toISOString())}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Data Source</div>
                  <div style={{ fontSize: '13px', color: '#1e293b', fontWeight: 700, marginTop: '4px', textTransform: 'capitalize' }}>
                    {String(generatedConfig.dataSource || selectedSavedReport?.dataSource || 'monthlyFinancial').replace(/([a-z])([A-Z])/g, '$1 $2')}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Report Type</div>
                  <div style={{ fontSize: '13px', color: '#1e293b', fontWeight: 700, marginTop: '4px', textTransform: 'capitalize' }}>
                    {String(generatedConfig.chartType || 'report').replace('_', ' ')}
                  </div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Data As Of</div>
                  <div style={{ fontSize: '13px', color: '#1e293b', fontWeight: 700, marginTop: '4px' }}>
                    {formatEstDateTime(previewDataAsOf) || 'Not available'}
                  </div>
                </div>
              </div>

              <div style={{ border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px', background: '#fff' }}>
                {previewError && (
                  <div style={{ padding: '10px 12px', borderRadius: '8px', background: '#fff7ed', border: '1px solid #fed7aa', color: '#9a3412', fontSize: '13px', fontWeight: 700 }}>
                    {previewError}
                  </div>
                )}
                {!previewError && (
                  <CustomReportPreview config={generatedConfig} rows={previewRows} tableRows={previewTableRows} tableColumns={previewTableColumns} currency={money.currency} locale={money.locale} />
                )}
              </div>

              {Array.isArray(generatedConfig.notes) && generatedConfig.notes.length > 0 && (
                <div style={{ marginTop: '14px', padding: '12px 14px', borderRadius: '10px', background: '#f8fafc', color: '#475569', fontSize: '12px', lineHeight: 1.5 }}>
                  <strong style={{ color: '#334155' }}>Notes: </strong>
                  {generatedConfig.notes.join(' ')}
                </div>
              )}
              </div>
            </>
          )}
        </section>

        <aside className="custom-report-no-print" style={{ gridColumn: 1, gridRow: 1, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <section style={{ background: 'white', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '18px', boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)' }}>
            <h2 style={{ fontSize: '16px', margin: '0 0 10px', color: '#1e293b' }}>Report Types</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {reportTypes.map((type) => {
                const active = selectedReportType === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    onClick={() => selectReportType(type)}
                    style={{
                      textAlign: 'left',
                      padding: '10px',
                      borderRadius: '10px',
                      border: active ? '2px solid #1F70C1' : '1px solid #e2e8f0',
                      background: active ? '#eff6ff' : '#f8fafc',
                      color: '#1e293b',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontSize: '13px', fontWeight: 800, marginBottom: '3px' }}>{type.label}</div>
                    <div style={{ fontSize: '11px', color: '#64748b', lineHeight: 1.35 }}>{type.description}</div>
                  </button>
                );
              })}
            </div>
          </section>

        </aside>
      </div>
    </div>
  );
}
