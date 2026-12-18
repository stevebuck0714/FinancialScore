import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { auditForbiddenAccess } from '@/lib/audit-logger';
import { canUseValuation } from '@/lib/qoe/server-access';
import { normalizeMarketApproach, validateMarketApproach } from '@/lib/business-valuation/market-approach';

export const dynamic = 'force-dynamic';

async function authorize(companyId: string, action: 'READ' | 'UPDATE') {
  const context = await requireAuth();
  if (!companyId) return { error: NextResponse.json({ error: 'companyId is required' }, { status: 400 }) };
  if (!(await validateCompanyAccess(companyId))) {
    await auditForbiddenAccess('ValuationMarketComparison', companyId, action);
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  if (!(await canUseValuation(companyId))) {
    return { error: NextResponse.json({ error: 'Forbidden: Valuation access required' }, { status: 403 }) };
  }
  return { context };
}

function failure(error: unknown, label: string) {
  const message = String((error as Error)?.message || error);
  if (message.startsWith('Unauthorized')) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  console.error(`${label}:`, error);
  return NextResponse.json({ error: label }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const companyId = String(request.nextUrl.searchParams.get('companyId') || '').trim();
    const auth = await authorize(companyId, 'READ');
    if (auth.error) return auth.error;
    const row = await prisma.valuationMarketComparison.findUnique({ where: { companyId }, select: { data: true, updatedAt: true } });
    return NextResponse.json({ marketComparison: normalizeMarketApproach(row?.data ?? {}), updatedAt: row?.updatedAt ?? null });
  } catch (error) {
    return failure(error, 'Failed to load market comparison');
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { companyId?: unknown; marketComparison?: unknown };
    const companyId = String(body.companyId || '').trim();
    const auth = await authorize(companyId, 'UPDATE');
    if (auth.error) return auth.error;

    const marketComparison = { ...normalizeMarketApproach(body.marketComparison), priceExcludesInventory: false };
    const invalid = validateMarketApproach(marketComparison);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

    const data = JSON.parse(JSON.stringify(marketComparison));
    const row = await prisma.valuationMarketComparison.upsert({
      where: { companyId },
      create: { companyId, data, updatedByUserId: auth.context.userId },
      update: { data, updatedByUserId: auth.context.userId },
      select: { updatedAt: true },
    });
    return NextResponse.json({ marketComparison, updatedAt: row.updatedAt });
  } catch (error) {
    return failure(error, 'Failed to save market comparison');
  }
}
