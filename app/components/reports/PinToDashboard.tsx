'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createDashboard, updateDashboard, type DashboardSummary } from './dashboardsApi';

export default function PinToDashboard({
  companyId,
  reportId,
  dashboards,
  onDashboardsChange,
}: {
  companyId: string;
  reportId: string;
  dashboards: DashboardSummary[];
  onDashboardsChange: (dashboards: DashboardSummary[]) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const pinnedCount = dashboards.filter((dashboard) => dashboard.widgets.some((widget) => widget.reportId === reportId)).length;

  useEffect(() => {
    if (!isOpen) return;
    const close = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [isOpen]);

  const run = async (request: () => Promise<{ dashboards: DashboardSummary[] }>) => {
    setError('');
    setIsSaving(true);
    try {
      onDashboardsChange((await request()).dashboards);
    } catch (requestError: any) {
      setError(requestError?.message || 'Failed to update the dashboard');
    } finally {
      setIsSaving(false);
    }
  };

  const toggle = (dashboard: DashboardSummary, pinned: boolean) => {
    void run(() => updateDashboard(companyId, dashboard.id, { action: pinned ? 'unpin' : 'pin', reportId }));
  };

  const createAndPin = () => {
    const name = window.prompt('Dashboard name');
    if (!name?.trim()) return;
    void run(() => createDashboard(companyId, name, reportId));
  };

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        style={{ border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', color: '#475569', padding: '8px 10px', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
      >
        {pinnedCount > 0 ? `Pinned to ${pinnedCount} Dashboard${pinnedCount === 1 ? '' : 's'}` : 'Pin to Dashboard'}
      </button>
      {isOpen && (
        <div style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, width: '260px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)', padding: '10px' }}>
          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 800, textTransform: 'uppercase', marginBottom: '6px' }}>Insight Dashboards</div>
          {dashboards.length === 0 && (
            <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '8px' }}>No dashboards yet.</div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '220px', overflowY: 'auto' }}>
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
          <button
            type="button"
            onClick={createAndPin}
            disabled={isSaving}
            style={{ marginTop: '8px', width: '100%', border: '1px solid #1F70C1', borderRadius: '7px', background: '#eff6ff', color: '#1F70C1', padding: '6px 8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
          >
            New Dashboard
          </button>
          {error && <div style={{ marginTop: '6px', fontSize: '11px', color: '#b91c1c', fontWeight: 700 }}>{error}</div>}
        </div>
      )}
    </div>
  );
}
