import prisma from '@/lib/prisma';

export const WIDGET_SIZES = ['small', 'medium', 'wide'] as const;
export type WidgetSize = (typeof WIDGET_SIZES)[number];

const MAX_NAME_LENGTH = 80;
const MAX_WIDGETS_PER_DASHBOARD = 24;

export class DashboardInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type DashboardSummary = {
  id: string;
  name: string;
  size: WidgetSize;
  createdAt: string;
  updatedAt: string;
  widgets: Array<{ reportId: string; position: number }>;
};

function cleanName(value: unknown): string {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new DashboardInputError('Enter a dashboard name.');
  if (name.length > MAX_NAME_LENGTH) throw new DashboardInputError(`Dashboard names can be at most ${MAX_NAME_LENGTH} characters.`);
  return name;
}

export function normalizeWidgetSize(value: unknown): WidgetSize {
  return WIDGET_SIZES.includes(value as WidgetSize) ? (value as WidgetSize) : 'medium';
}

async function requireDashboard(companyId: string, dashboardId: unknown) {
  const dashboard = await prisma.insightDashboard.findFirst({
    where: { id: String(dashboardId || ''), companyId },
    select: { id: true },
  });
  if (!dashboard) throw new DashboardInputError('Dashboard not found.', 404);
  return dashboard;
}

export async function listDashboards(companyId: string): Promise<DashboardSummary[]> {
  const rows = await prisma.insightDashboard.findMany({
    where: { companyId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      size: true,
      createdAt: true,
      updatedAt: true,
      widgets: { orderBy: { position: 'asc' }, select: { reportId: true, position: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    size: normalizeWidgetSize(row.size),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    widgets: row.widgets,
  }));
}

export async function createDashboard(companyId: string, userId: string | null, name: unknown): Promise<string> {
  const created = await prisma.insightDashboard.create({
    data: { companyId, createdByUserId: userId, name: cleanName(name) },
    select: { id: true },
  });
  return created.id;
}

export async function renameDashboard(companyId: string, dashboardId: unknown, name: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  await prisma.insightDashboard.update({ where: { id: dashboard.id }, data: { name: cleanName(name) } });
}

export async function resizeDashboard(companyId: string, dashboardId: unknown, size: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  if (!WIDGET_SIZES.includes(size as WidgetSize)) throw new DashboardInputError('Unknown dashboard size.');
  await prisma.insightDashboard.update({ where: { id: dashboard.id }, data: { size: size as WidgetSize } });
}

export async function deleteDashboard(companyId: string, dashboardId: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  await prisma.insightDashboard.delete({ where: { id: dashboard.id } });
}

export async function pinReport(companyId: string, dashboardId: unknown, reportId: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  const report = await prisma.customReport.findFirst({
    where: { id: String(reportId || ''), companyId },
    select: { id: true },
  });
  if (!report) throw new DashboardInputError('Report not found.', 404);
  const widgets = await prisma.insightDashboardWidget.findMany({
    where: { dashboardId: dashboard.id },
    select: { reportId: true, position: true },
  });
  if (widgets.some((widget) => widget.reportId === report.id)) return;
  if (widgets.length >= MAX_WIDGETS_PER_DASHBOARD) {
    throw new DashboardInputError(`A dashboard can hold at most ${MAX_WIDGETS_PER_DASHBOARD} reports.`);
  }
  const position = widgets.reduce((max, widget) => Math.max(max, widget.position), -1) + 1;
  await prisma.$transaction([
    prisma.insightDashboardWidget.create({ data: { dashboardId: dashboard.id, reportId: report.id, position } }),
    prisma.insightDashboard.update({ where: { id: dashboard.id }, data: { updatedAt: new Date() } }),
  ]);
}

export async function unpinReport(companyId: string, dashboardId: unknown, reportId: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  await prisma.$transaction([
    prisma.insightDashboardWidget.deleteMany({ where: { dashboardId: dashboard.id, reportId: String(reportId || '') } }),
    prisma.insightDashboard.update({ where: { id: dashboard.id }, data: { updatedAt: new Date() } }),
  ]);
}

/** Saves widget order. The list must contain exactly the reports already pinned. */
export async function saveLayout(companyId: string, dashboardId: unknown, layout: unknown): Promise<void> {
  const dashboard = await requireDashboard(companyId, dashboardId);
  if (!Array.isArray(layout)) throw new DashboardInputError('Layout must be a list of widgets.');
  const next = layout.map((item: any) => ({ reportId: String(item?.reportId || '') }));
  const existing = await prisma.insightDashboardWidget.findMany({
    where: { dashboardId: dashboard.id },
    select: { id: true, reportId: true },
  });
  const existingIds = new Set(existing.map((widget) => widget.reportId));
  const nextIds = new Set(next.map((item) => item.reportId));
  if (nextIds.size !== next.length || nextIds.size !== existingIds.size || next.some((item) => !existingIds.has(item.reportId))) {
    throw new DashboardInputError('This dashboard changed while you were editing it. Reload and try again.', 409);
  }
  const widgetIdByReport = new Map(existing.map((widget) => [widget.reportId, widget.id]));
  await prisma.$transaction([
    ...next.map((item, position) => prisma.insightDashboardWidget.update({
      where: { id: widgetIdByReport.get(item.reportId)! },
      data: { position },
    })),
    prisma.insightDashboard.update({ where: { id: dashboard.id }, data: { updatedAt: new Date() } }),
  ]);
}
