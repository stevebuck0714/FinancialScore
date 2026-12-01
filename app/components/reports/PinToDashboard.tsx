'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createDashboard, updateDashboard, type DashboardSummary } from './dashboardsApi';

type Confirmation = { text: string; dashboardId: string | null };

const CONFIRMATION_MS = 6000;

export default function PinToDashboard({
  companyId,
  reportId,
  dashboards,
  onDashboardsChange,
  onViewDashboard,
}: {
  companyId: string;
  reportId: string;
  dashboards: DashboardSummary[];
  onDashboardsChange: (dashboards: DashboardSummary[]) => void;
  onViewDashboard: (dashboardId: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const pinnedCount = dashboards.filter((dashboard) => dashboard.widgets.some((widget) => widget.reportId === reportId)).length;

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [isOpen]);

  useEffect(() => {
    if (!confirmation) return;
    const timer = window.setTimeout(() => setConfirmation(null), CONFIRMATION_MS);
    return () => window.clearTimeout(timer);
  }, [confirmation]);

  const run = async (
    request: () => Promise<{ dashboards: DashboardSummary[]; dashboardId?: string }>,
    describe: (result: { dashboards: DashboardSummary[]; dashboardId?: string }) => Confirmation
  ) => {
    setError('');
    setIsSaving(true);
    try {
      const result = await request();
      onDashboardsChange(result.dashboards);
      setIsOpen(false);
      setConfirmation(describe(result));
    } catch (requestError: any) {
      setError(requestError?.message || 'Failed to update the dashboard');
    } finally {
      setIsSaving(false);
    }
  };

  const toggle = (dashboard: DashboardSummary, pinned: boolean) => {
    void run(
      () => updateDashboard(companyId, dashboard.id, { action: pinned ? 'unpin' : 'pin', reportId }),
      () => (pinned
        ? { text: `Removed from ${dashboard.name}`, dashboardId: null }
        : { text: `Pinned to ${dashboard.name}`, dashboardId: dashboard.id })
    );
  };

  const createAndPin = () => {
    const name = window.prompt('Dashboard name');
    if (!name?.trim()) return;
    void run(
      () => createDashboard(companyId, name, reportId),
      (result) => ({ text: `Pinned to ${name.trim()}`, dashboardId: result.dashboardId || null })
    );
  };

  return (
    <div ref={containerRef} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '8px' }}>
      {confirmation && (
        <span role="status" style={{ fontSize: '12px', fontWeight: 700, color: '#15803d', whiteSpace: 'nowrap' }}>
          {confirmation.text}
          {confirmation.dashboardId && (
            <>
              {' · '}
              <button
                type="button"
                onClick={() => onViewDashboard(confirmation.dashboardId!)}
                style={{ border: 'none', background: 'transparent', padding: 0, color: '#1F70C1', fontSize: '12px', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}
              >
                View Dashboard
              </button>
            </>
          )}
        </span>
      )}
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        style={{ border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
      >
        {pinnedCount > 0 ? `Pinned to ${pinnedCount} Dashboard${pinnedCount === 1 ? '' : 's'}` : 'Pin to Dashboard'}
      </button>
      {isOpen && (
        <div style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, width: '260px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)', padding: '10px' }}>
          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase', marginBottom: '6px' }}>Pin to</div>
          {dashboards.length === 0 && (
            <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '4px' }}>No dashboards yet.</div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '220px', overflowY: 'auto' }}>
            {dashboards.map((dashboard) => {
              const pinned = dashboard.widgets.some((widget) => widget.reportId === reportId);
              return (
                <label key={dashboard.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#1e293b', cursor: isSaving ? 'wait' : 'pointer' }}>
                  <input type="checkbox" checked={pinned} disabled={isSaving} onChange={() => toggle(dashboard, pinned)} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dashboard.name}</span>
                </label>
              );
            })}
          </div>
          {isSaving && <div style={{ marginTop: '6px', fontSize: '11px', color: '#64748b' }}>Saving...</div>}
          <div style={{ borderTop: '1px solid #e2e8f0', marginTop: '10px', paddingTop: '8px' }}>
            <button
              type="button"
              onClick={createAndPin}
              disabled={isSaving}
              style={{ border: 'none', background: 'transparent', padding: 0, color: '#1F70C1', fontSize: '12px', fontWeight: 700, cursor: isSaving ? 'not-allowed' : 'pointer' }}
            >
              + New Dashboard
            </button>
          </div>
          {error && <div style={{ marginTop: '6px', fontSize: '11px', color: '#b91c1c', fontWeight: 700 }}>{error}</div>}
        </div>
      )}
    </div>
  );
}
