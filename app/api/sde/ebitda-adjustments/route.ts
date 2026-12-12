import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { presentCompanyJson } from '@/lib/currency/api-response';
import { loadEbitdaAdjustments } from '@/lib/sde/ebitda-adjustments';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const sp = request.nextUrl.searchParams;
    const companyId = String(sp.get('companyId') || '').trim();
    if (!companyId) return NextResponse.json({ error: 'companyId is required' }, { status: 400 });

    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) {
      await auditForbiddenAccess('SdeEbitdaAdjustments', companyId, 'READ');
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const asOfMonth = String(sp.get('asOfMonth') || '').trim() || null;
    // `history=24` widens the per-account load (for the accounts download) without changing LTM math.
    const historyCount = sp.get('history') === '24' ? 24 : sp.get('history') === '12' ? 12 : 0;
    return NextResponse.json(
      await presentCompanyJson(request, companyId, await loadEbitdaAdjustments(companyId, { asOfMonth, historyCount })),
    );
  } catch (error: any) {
    console.error('SDE EBITDA adjustments GET failed:', error);
    return NextResponse.json(
      { error: 'Failed to load EBITDA adjustments', detail: String(error?.message || error) },
      { status: 500 },
    );
  }
}
