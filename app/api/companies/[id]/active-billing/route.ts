import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { listActiveCompanyBilling } from '@/lib/company-billing';

export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const context = await requireAuth();
    const { id: companyId } = await params;
    const role = String(context.role || '').toUpperCase();

    if ((role !== 'SITEADMIN' && role !== 'CONSULTANT') || !(await validateCompanyAccess(companyId))) {
      await auditForbiddenAccess('Company', companyId, 'READ_ACTIVE_BILLING');
      return NextResponse.json({ error: 'Forbidden: Access to this company denied' }, { status: 403 });
    }

    const items = await listActiveCompanyBilling(companyId);
    return NextResponse.json({
      items: items.map(({ key, label, plan, amount }) => ({ key, label, plan, amount })),
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Unauthorized')) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }
    console.error('Failed to load active company billing', error);
    return NextResponse.json({ error: 'Failed to load active billing' }, { status: 500 });
  }
}
