import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireCompanyAccess, requireSiteAdmin } from '@/lib/tenant-security';
import { authErrorStatus, parseProjectChargeInput } from '@/lib/billing/project-charges';

const publicFields = {
  id: true,
  companyId: true,
  projectName: true,
  description: true,
  amount: true,
  dueDate: true,
  status: true,
  paidAt: true,
  cardLast4: true,
  cardType: true,
  createdAt: true,
} as const;

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : 'Request failed';
  return NextResponse.json({ success: false, error: message }, { status: authErrorStatus(message) });
}

export async function GET(request: NextRequest) {
  try {
    const companyId = request.nextUrl.searchParams.get('companyId') || '';
    if (!companyId) return NextResponse.json({ success: false, error: 'Company ID is required' }, { status: 400 });
    const context = await requireCompanyAccess(companyId);
    const charges = await prisma.projectCharge.findMany({
      where: { companyId, ...(context.role === 'SITEADMIN' ? {} : { status: { not: 'VOID' } }) },
      orderBy: { createdAt: 'desc' },
      select: publicFields,
    });
    return NextResponse.json({ success: true, charges });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const context = await requireSiteAdmin();
    const body = await request.json().catch(() => ({}));
    const companyId = String(body?.companyId || '');
    const company = companyId ? await prisma.company.findUnique({ where: { id: companyId }, select: { id: true } }) : null;
    if (!company) return NextResponse.json({ success: false, error: 'Company not found' }, { status: 404 });
    const input = parseProjectChargeInput(body);
    if (typeof input === 'string') return NextResponse.json({ success: false, error: input }, { status: 400 });
    const charge = await prisma.projectCharge.create({
      data: { companyId, ...input, createdByEmail: context.email },
      select: publicFields,
    });
    await prisma.subscriptionEvent.create({
      data: { companyId, eventType: 'project_charge_created', newValue: charge.id, notes: `${input.projectName}: $${input.amount.toFixed(2)}`, createdBy: context.email },
    });
    return NextResponse.json({ success: true, charge });
  } catch (error) {
    return failure(error);
  }
}

/** Voids an unpaid charge. Paid charges are refunded in USAePay, not here. */
export async function PATCH(request: NextRequest) {
  try {
    const context = await requireSiteAdmin();
    const body = await request.json().catch(() => ({}));
    const id = String(body?.id || '');
    if (body?.action !== 'void' || !id) return NextResponse.json({ success: false, error: 'Unsupported action' }, { status: 400 });
    const result = await prisma.projectCharge.updateMany({ where: { id, status: 'UNPAID' }, data: { status: 'VOID' } });
    if (result.count === 0) return NextResponse.json({ success: false, error: 'Only unpaid charges can be voided.' }, { status: 409 });
    const charge = await prisma.projectCharge.findUnique({ where: { id }, select: publicFields });
    if (charge) {
      await prisma.subscriptionEvent.create({
        data: { companyId: charge.companyId, eventType: 'project_charge_voided', newValue: id, notes: charge.projectName, createdBy: context.email },
      });
    }
    return NextResponse.json({ success: true, charge });
  } catch (error) {
    return failure(error);
  }
}
