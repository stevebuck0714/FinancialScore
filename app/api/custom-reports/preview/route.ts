import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { buildLegacyPreview } from '@/lib/custom-reports/legacy-preview';
import { buildSavedSpecPreview, legacyConfigDataAsOf } from '@/lib/corelytics-insights/engine/saved-preview';
import { presentCompanyJson } from '@/lib/currency/api-response';

export async function POST(request: NextRequest) {
  try {
    await requireAuth();

    const body = await request.json();
    const companyId = String(body?.companyId || '').trim();
    const config = body?.reportConfig || {};

    if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });

    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) {
      await auditForbiddenAccess('CustomReports', companyId, 'PREVIEW');
      return NextResponse.json({ error: 'Forbidden: Access to this company denied' }, { status: 403 });
    }

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { industrySector: true, industrySectorCategory: true, userDefinedAllocations: true, forceOperationalMockData: true },
    });
    const customReports = (company?.userDefinedAllocations as any)?.customReports || {};
    if (customReports.enabledByAdmin !== true) {
      return NextResponse.json({ error: 'Corelytics Insights is disabled for this company.' }, { status: 403 });
    }

    const savedSpecBody = await buildSavedSpecPreview(companyId, config);
    if (savedSpecBody) {
      return NextResponse.json(await presentCompanyJson(request, companyId, savedSpecBody));
    }

    if (body?.previewMode === 'thumbnail') {
      return NextResponse.json({
        rows: [],
        tableColumns: [],
        tableRows: [],
        thumbnailUnavailable: true,
        dataAsOf: await legacyConfigDataAsOf(companyId, config),
      });
    }

    const result = await buildLegacyPreview(companyId, config, company);
    if (result.status !== 200) {
      return NextResponse.json(result.body, { status: result.status });
    }
    const dataAsOf = await legacyConfigDataAsOf(companyId, config);
    return NextResponse.json(await presentCompanyJson(request, companyId, { ...result.body, dataAsOf }));
  } catch (error: any) {
    const message = String(error?.message || 'Failed to build report preview');
    const status = message.toLowerCase().includes('unauthorized') ? 401 : 500;
    console.error('Custom Reports preview error:', error);
    if (status !== 401) {
      return NextResponse.json({
        rows: [],
        tableColumns: [],
        tableRows: [],
        fields: [],
        fieldCatalog: [],
        previewError: message,
      });
    }
    return NextResponse.json({ error: message }, { status });
  }
}
