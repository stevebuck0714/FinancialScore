import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { loadSbaQoeReport } from '@/lib/qoe/sba-report-data';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The SBA QoE Report is under review, so only Site Admins can load it. */
export async function GET(request: NextRequest) {
  try {
    const context = await requireAuth();
    const companyId = String(request.nextUrl.searchParams.get('companyId') || '').trim();
    if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    if (context.role !== 'SITEADMIN' || !(await validateCompanyAccess(companyId))) {
      await auditForbiddenAccess('SBA QoE Report', companyId, 'READ');
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.json(await loadSbaQoeReport(companyId));
  } catch (error) {
    const message = String((error as Error)?.message || error);
    if (message.startsWith('Unauthorized')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    console.error('SBA QoE report GET failed:', error);
    return NextResponse.json({ error: 'Failed to build the SBA QoE Report', detail: message }, { status: 500 });
  }
}
