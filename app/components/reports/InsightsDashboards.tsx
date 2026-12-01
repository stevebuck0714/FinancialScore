'use client';

import React, { useState } from 'react';
import { formatEstDateTime } from '@/lib/time/eastern';
import CustomReportPreview from './CustomReportPreview';
import type { SavedCustomReport } from './InsightsLibrary';
import { useLazyReportPreview } from './useLazyReportPreview';
import {
  createDashboard,
  deleteDashboard,
  updateDashboard,
  WIDGET_SIZE_OPTIONS,
  type DashboardSummary,
  type WidgetSize,
} from './dashboardsApi';

const SIZE_SPAN: Record<WidgetSize, number> = { small: 2, medium: 3, wide: 6 };
const SIZE_HEIGHT: Record<WidgetSize, number> = { small: 300, medium: 380, wide: 420 };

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

const smallButtonStyle: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '7px',
  background: '#fff',
  color: '#475569',
  padding: '5px 8px',
  fontSize: '11px',
  fontWeight: 700,
  cursor: 'pointer',
};

const headerButtonStyle: React.CSSProperties = {
  border: '1px solid #cbd5e1',
  borderRadius: '8px',
  background: '#fff',
  color: '#475569',
  padding: '7px 10px',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
};

function chartTypeLabel(report: SavedCustomReport): string {
  return String(report.chartType || report.config?.chartType || 'report').replace('_', ' ');
}

function DashboardWidget({
  report,
  companyId,
  currency,
  locale,
  size,
  isFirst,
  isLast,
  disabled,
  onOpen,
  onMove,
  onRemove,
}: {
  report: SavedCustomReport;
  companyId: string;
  currency: string;
  locale?: string;
  size: WidgetSize;
  isFirst: boolean;
  isLast: boolean;
  disabled: boolean;
  onOpen: () => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  const { containerRef, preview } = useLazyReportPreview({ companyId, config: report.config, previewMode: 'full' });

  return (
    <div style={{ gridColumn: `span ${SIZE_SPAN[size]}`, border: '1px solid #e2e8f0', borderRadius: '12px', background: '#fff', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div style={{ padding: '12px 12px 0', display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <button
          type="button"
          onClick={onOpen}
          style={{ textAlign: 'left', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: '14px', fontWeight: 800, color: '#1e293b', lineHeight: 1.3 }}
        >
          {report.title || 'Custom Report'}
        </button>
        <div style={{ fontSize: '11px', color: '#64748b', textTransform: 'capitalize' }}>
          {chartTypeLabel(report)} · {report.datasetLabel || 'Financials'}
        </div>
        <div style={{ fontSize: '11px', color: '#475569', fontWeight: 700 }}>
          Data as of {preview.status === 'loading' ? '…' : (formatEstDateTime(preview.dataAsOf) || 'Not available')}
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', paddingTop: '4px' }}>
          <button type="button" disabled={disabled || isFirst} onClick={() => onMove(-1)} style={{ ...smallButtonStyle, opacity: isFirst ? 0.5 : 1 }}>
            Move Earlier
          </button>
          <button type="button" disabled={disabled || isLast} onClick={() => onMove(1)} style={{ ...smallButtonStyle, opacity: isLast ? 0.5 : 1 }}>
            Move Later
          </button>
          <button type="button" onClick={onOpen} style={{ ...smallButtonStyle, border: '1px solid #1F70C1', background: '#eff6ff', color: '#1F70C1' }}>
            Open
          </button>
          <button type="button" disabled={disabled} onClick={onRemove} style={{ ...smallButtonStyle, border: '1px solid #fecaca', color: '#b91c1c' }}>
            Remove
          </button>
        </div>
      </div>
      <div ref={containerRef} style={{ height: `${SIZE_HEIGHT[size]}px`, overflow: 'auto', padding: '0 12px 12px' }}>
        {preview.status === 'loading' && (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '12px' }}>Loading...</div>
        )}
        {preview.status === 'error' && (
          <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '12px' }}>Preview unavailable</div>
        )}
        {preview.status === 'ready' && (
          <CustomReportPreview
            config={report.config}
            rows={preview.rows}
            tableRows={preview.tableRows}
            tableColumns={preview.tableColumns}
            currency={currency}
            locale={locale}
          />
        )}
      </div>
    </div>
  );
}

export default function InsightsDashboards({
  companyId,
  currency,
  locale,
  reports,
  dashboards,
  isLoading,
  loadError,
  selectedDashboardId,
  onSelectDashboard,
  onDashboardsChange,
  onOpenReport,
}: {
  companyId: string;
  currency: string;
  locale?: string;
  reports: SavedCustomReport[];
  dashboards: DashboardSummary[];
  isLoading: boolean;
  loadError: string;
  selectedDashboardId: string | null;
  onSelectDashboard: (dashboardId: string | null) => void;
  onDashboardsChange: (dashboards: DashboardSummary[]) => void;
  onOpenReport: (report: SavedCustomReport) => void;
}) {
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const dashboard = dashboards.find((item) => item.id === selectedDashboardId) || dashboards[0] || null;
  const reportsById = new Map(reports.map((report) => [report.id, report]));

  const run = async (request: () => Promise<{ dashboards: DashboardSummary[]; dashboardId?: string }>, fallback: string) => {
    setError('');
    setIsSaving(true);
    try {
      const result = await request();
      onDashboardsChange(result.dashboards);
      return result;
    } catch (requestError: any) {
      setError(requestError?.message || fallback);
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const createNew = async () => {
    const name = window.prompt('Dashboard name');
    if (!name?.trim()) return;
    const result = await run(() => createDashboard(companyId, name), 'Failed to create dashboard');
    if (result?.dashboardId) onSelectDashboard(result.dashboardId);
  };

  const rename = async () => {
    if (!dashboard) return;
    const name = window.prompt('Rename dashboard', dashboard.name);
    if (!name?.trim() || name.trim() === dashboard.name) return;
    await run(() => updateDashboard(companyId, dashboard.id, { action: 'rename', name }), 'Failed to rename dashboard');
  };

  const remove = async () => {
    if (!dashboard) return;
    if (!window.confirm(`Delete "${dashboard.name}"? The reports stay in your Library.`)) return;
    const result = await run(() => deleteDashboard(companyId, dashboard.id), 'Failed to delete dashboard');
    if (result) onSelectDashboard(result.dashboards[0]?.id || null);
  };

  const saveLayout = (widgets: DashboardSummary['widgets']) => {
    if (!dashboard) return;
    const previous = dashboards;
    onDashboardsChange(dashboards.map((item) => (item.id === dashboard.id ? { ...item, widgets } : item)));
    void run(
      () => updateDashboard(companyId, dashboard.id, { action: 'layout', widgets: widgets.map(({ reportId }) => ({ reportId })) }),
      'Failed to save the dashboard layout'
    ).then((result) => {
      if (!result) onDashboardsChange(previous);
    });
  };

  const resizeDashboard = (size: WidgetSize) => {
    if (!dashboard || size === dashboard.size) return;
    const previous = dashboards;
    onDashboardsChange(dashboards.map((item) => (item.id === dashboard.id ? { ...item, size } : item)));
    void run(() => updateDashboard(companyId, dashboard.id, { action: 'resize', size }), 'Failed to save the chart size').then((result) => {
      if (!result) onDashboardsChange(previous);
    });
  };

  const moveWidget = (index: number, offset: -1 | 1) => {
    if (!dashboard) return;
    const widgets = [...dashboard.widgets];
    const target = index + offset;
    if (target < 0 || target >= widgets.length) return;
    [widgets[index], widgets[target]] = [widgets[target], widgets[index]];
    saveLayout(widgets.map((widget, position) => ({ ...widget, position })));
  };

  const removeWidget = (reportId: string) => {
    if (!dashboard) return;
    void run(() => updateDashboard(companyId, dashboard.id, { action: 'unpin', reportId }), 'Failed to remove the report');
  };

  const shownError = error || loadError;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
        <div>
          <h2 style={{ fontSize: '18px', margin: 0, color: '#1e293b' }}>Insight Dashboards</h2>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>Pin saved reports to a dashboard from the report view. Everyone in the company sees the same dashboards.</div>
        </div>
        <button type="button" onClick={createNew} disabled={isSaving} style={{ ...headerButtonStyle, border: '1px solid #1F70C1', background: '#eff6ff', color: '#1F70C1' }}>
          New Dashboard
        </button>
      </div>

      {dashboards.length > 0 && dashboard && (
        <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: '14px' }}>
          <label style={{ minWidth: '240px' }}>
            <span style={controlLabelStyle}>Dashboard</span>
            <select value={dashboard.id} onChange={(event) => onSelectDashboard(event.target.value)} style={{ ...controlStyle, width: '100%' }}>
              {dashboards.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label style={{ minWidth: '140px' }}>
            <span style={controlLabelStyle}>Chart Size</span>
            <select
              value={dashboard.size}
              disabled={isSaving}
              onChange={(event) => resizeDashboard(event.target.value as WidgetSize)}
              style={{ ...controlStyle, width: '100%' }}
            >
              {WIDGET_SIZE_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={rename} disabled={isSaving} style={headerButtonStyle}>
            Rename
          </button>
          <button type="button" onClick={remove} disabled={isSaving} style={{ ...headerButtonStyle, border: '1px solid #fecaca', color: '#b91c1c' }}>
            Delete
          </button>
        </div>
      )}

      {shownError && (
        <div style={{ marginBottom: '10px', padding: '8px 10px', borderRadius: '8px', background: '#fef2f2', color: '#991b1b', fontSize: '12px', fontWeight: 700 }}>
          {shownError}
        </div>
      )}
      {isLoading && dashboards.length === 0 && (
        <div style={{ color: '#64748b', fontSize: '13px' }}>Loading dashboards...</div>
      )}
      {!isLoading && dashboards.length === 0 && !shownError && (
        <div style={{ color: '#64748b', fontSize: '13px', lineHeight: 1.4, padding: '18px', border: '1px dashed #cbd5e1', borderRadius: '12px', background: '#f8fafc' }}>
          No dashboards yet. Create one, then open a report from the Library and use Pin to Dashboard.
        </div>
      )}
      {dashboard && dashboard.widgets.length === 0 && (
        <div style={{ color: '#64748b', fontSize: '13px', lineHeight: 1.4, padding: '18px', border: '1px dashed #cbd5e1', borderRadius: '12px', background: '#f8fafc' }}>
          No reports on this dashboard yet. Open a report from the Library and use Pin to Dashboard.
        </div>
      )}

      {dashboard && dashboard.widgets.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: '14px' }}>
          {dashboard.widgets.map((widget, index) => {
            const report = reportsById.get(widget.reportId);
            if (!report) {
              return (
                <div key={widget.reportId} style={{ gridColumn: `span ${SIZE_SPAN[dashboard.size]}`, border: '1px dashed #cbd5e1', borderRadius: '12px', padding: '14px', color: '#64748b', fontSize: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  This report is not in the loaded Library list.
                  <button type="button" onClick={() => removeWidget(widget.reportId)} style={{ ...smallButtonStyle, border: '1px solid #fecaca', color: '#b91c1c' }}>
                    Remove
                  </button>
                </div>
              );
            }
            return (
              <DashboardWidget
                key={widget.reportId}
                report={report}
                companyId={companyId}
                currency={currency}
                locale={locale}
                size={dashboard.size}
                isFirst={index === 0}
                isLast={index === dashboard.widgets.length - 1}
                disabled={isSaving}
                onOpen={() => onOpenReport(report)}
                onMove={(offset) => moveWidget(index, offset)}
                onRemove={() => removeWidget(widget.reportId)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
