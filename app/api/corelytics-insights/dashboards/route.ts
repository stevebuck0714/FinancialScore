import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/tenant-security';
import { assertInsightsAccess } from '@/lib/corelytics-insights/access';
import {
  createDashboard,
  DashboardInputError,
  deleteDashboard,
  listDashboards,
  pinReport,
  renameDashboard,
  resizeDashboard,
  saveLayout,
  unpinReport,
} from '@/lib/corelytics-insights/dashboards';

function errorResponse(error: any, fallback: string) {
  if (error instanceof DashboardInputError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  const message = String(error?.message || fallback);
  if (message.toLowerCase().includes('unauthorized')) {
    return NextResponse.json({ error: message }, { status: 401 });
  }
  console.error('Corelytics Insights dashboards error:', error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

function userIdFrom(context: { userId: string }): string | null {
  return context.userId === 'dev-bypass-user' ? null : context.userId;
}

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const companyId = String(new URL(request.url).searchParams.get('companyId') || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'DASHBOARDS_LIST');
    if (accessError) return accessError;
    return NextResponse.json({ dashboards: await listDashboards(companyId) });
  } catch (error: any) {
    return errorResponse(error, 'Failed to load dashboards');
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = await requireAuth();
    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'DASHBOARD_CREATE');
    if (accessError) return accessError;
    const dashboardId = await createDashboard(companyId, userIdFrom(context), body?.name);
    if (body?.reportId) await pinReport(companyId, dashboardId, body.reportId);
    return NextResponse.json({ dashboardId, dashboards: await listDashboards(companyId) });
  } catch (error: any) {
    return errorResponse(error, 'Failed to create dashboard');
  }
}

export async function PATCH(request: NextRequest) {
  try {
    await requireAuth();
    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'DASHBOARD_UPDATE');
    if (accessError) return accessError;
    switch (body?.action) {
      case 'rename':
        await renameDashboard(companyId, body.dashboardId, body.name);
        break;
      case 'pin':
        await pinReport(companyId, body.dashboardId, body.reportId);
        break;
      case 'unpin':
        await unpinReport(companyId, body.dashboardId, body.reportId);
        break;
      case 'resize':
        await resizeDashboard(companyId, body.dashboardId, body.size);
        break;
      case 'layout':
        await saveLayout(companyId, body.dashboardId, body.widgets);
        break;
      default:
        throw new DashboardInputError('Unknown dashboard action.');
    }
    return NextResponse.json({ dashboards: await listDashboards(companyId) });
  } catch (error: any) {
    return errorResponse(error, 'Failed to update dashboard');
  }
}

export async function DELETE(request: NextRequest) {
  try {
    await requireAuth();
    const params = new URL(request.url).searchParams;
    const companyId = String(params.get('companyId') || '').trim();
    const accessError = await assertInsightsAccess(companyId, 'DASHBOARD_DELETE');
    if (accessError) return accessError;
    await deleteDashboard(companyId, params.get('dashboardId'));
    return NextResponse.json({ dashboards: await listDashboards(companyId) });
  } catch (error: any) {
    return errorResponse(error, 'Failed to delete dashboard');
  }
}
