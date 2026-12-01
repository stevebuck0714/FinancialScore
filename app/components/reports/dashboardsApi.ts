import type { DashboardSummary, WidgetSize } from '@/lib/corelytics-insights/dashboards';

export type { DashboardSummary, WidgetSize };

export const WIDGET_SIZE_OPTIONS: Array<{ id: WidgetSize; label: string }> = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'wide', label: 'Wide' },
];

type DashboardsResponse = { dashboards: DashboardSummary[]; dashboardId?: string };

async function send(method: string, url: string, body?: unknown): Promise<DashboardsResponse> {
  const response = await fetch(url, {
    method,
    cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || 'Dashboard request failed');
  return { dashboards: Array.isArray(data?.dashboards) ? data.dashboards : [], dashboardId: data?.dashboardId };
}

const BASE = '/api/corelytics-insights/dashboards';

export function fetchDashboards(companyId: string) {
  return send('GET', `${BASE}?companyId=${encodeURIComponent(companyId)}`);
}

export function createDashboard(companyId: string, name: string, reportId?: string) {
  return send('POST', BASE, { companyId, name, reportId });
}

export function updateDashboard(
  companyId: string,
  dashboardId: string,
  change:
    | { action: 'rename'; name: string }
    | { action: 'pin' | 'unpin'; reportId: string }
    | { action: 'resize'; size: WidgetSize }
    | { action: 'layout'; widgets: Array<{ reportId: string }> }
) {
  return send('PATCH', BASE, { companyId, dashboardId, ...change });
}

export function deleteDashboard(companyId: string, dashboardId: string) {
  return send('DELETE', `${BASE}?companyId=${encodeURIComponent(companyId)}&dashboardId=${encodeURIComponent(dashboardId)}`);
}
