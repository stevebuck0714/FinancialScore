import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { validateCompanyAccess } from '@/lib/tenant-security';

/** Returns an error response unless the caller can access the company and Insights is enabled for it. */
export async function assertInsightsAccess(companyId: string, action: string): Promise<NextResponse | null> {
  if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
  const hasAccess = await validateCompanyAccess(companyId);
  if (!hasAccess) {
    await auditForbiddenAccess('CorelyticsInsights', companyId, action);
    return NextResponse.json({ error: 'Forbidden: Access to this company denied' }, { status: 403 });
  }
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { userDefinedAllocations: true },
  });
  if ((company?.userDefinedAllocations as any)?.customReports?.enabledByAdmin !== true) {
    return NextResponse.json({ error: 'Corelytics Insights is disabled for this company.' }, { status: 403 });
  }
  return null;
}
