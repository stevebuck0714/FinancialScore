import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { loadAccountTransactions } from '@/lib/sde/account-transactions';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const sp = request.nextUrl.searchParams;
    const companyId = String(sp.get('companyId') || '').trim();
    const mappingId = String(sp.get('mappingId') || '').trim();
    const asOfMonth = String(sp.get('asOfMonth') || '').trim();
    if (!companyId || !mappingId || !/^\d{4}-\d{2}$/.test(asOfMonth)) {
      return NextResponse.json({ error: 'companyId, mappingId and asOfMonth (YYYY-MM) are required' }, { status: 400 });
    }

    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) {
      await auditForbiddenAccess('SdeAccountTransactions', companyId, 'READ');
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const result = await loadAccountTransactions(companyId, mappingId, asOfMonth);
    if (!result) return NextResponse.json({ error: 'Account mapping not found' }, { status: 404 });
    return NextResponse.json(await presentCompanyJson(request, companyId, result));
  } catch (error: any) {
    console.error('SDE account transactions GET failed:', error);
    return NextResponse.json(
      { error: 'Failed to load account transactions', detail: String(error?.message || error) },
      { status: 500 },
    );
  }
}
