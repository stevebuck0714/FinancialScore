import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { processPayment, validateCardNumber, validateExpirationDate } from '@/lib/usaepay';
import { authErrorStatus } from '@/lib/billing/project-charges';

export async function POST(request: NextRequest) {
  let claimedChargeId: string | null = null;
  let charged = false;
  try {
    const context = await requireAuth();
    const body = await request.json().catch(() => ({}));
    const { chargeId, cardNumber, cardholderName, expirationMonth, expirationYear, cvv, billingAddress } = body || {};

    if (!chargeId) return NextResponse.json({ success: false, error: 'Project charge is required' }, { status: 400 });
    if (!cardNumber || !cardholderName || !expirationMonth || !expirationYear || !cvv) {
      return NextResponse.json({ success: false, error: 'Missing card information' }, { status: 400 });
    }
    if (!validateCardNumber(String(cardNumber)) || !validateExpirationDate(String(expirationMonth), String(expirationYear))) {
      return NextResponse.json({ success: false, error: 'Card number or expiration date is not valid' }, { status: 400 });
    }
    if (!billingAddress?.street || !billingAddress?.city || !billingAddress?.state || !billingAddress?.zip) {
      return NextResponse.json({ success: false, error: 'Missing billing address' }, { status: 400 });
    }

    const charge = await prisma.projectCharge.findUnique({
      where: { id: String(chargeId) },
      include: { company: { select: { id: true, name: true, consultantId: true } } },
    });
    if (!charge) return NextResponse.json({ success: false, error: 'Project charge not found' }, { status: 404 });
    if (!(await validateCompanyAccess(charge.companyId))) {
      return NextResponse.json({ success: false, error: 'Forbidden: Access denied' }, { status: 403 });
    }

    // Claim the charge so a second submission cannot charge the card twice.
    const claimed = await prisma.projectCharge.updateMany({ where: { id: charge.id, status: 'UNPAID' }, data: { status: 'PROCESSING' } });
    if (claimed.count === 0) {
      return NextResponse.json({ success: false, error: charge.status === 'PAID' ? 'This project is already paid.' : 'This project charge is not open for payment.' }, { status: 409 });
    }
    claimedChargeId = charge.id;

    const invoice = `PROJECT-${charge.id}`;
    const payment = await processPayment({
      amount: charge.amount,
      cardNumber: String(cardNumber),
      cardholderName: String(cardholderName),
      expirationMonth: String(expirationMonth),
      expirationYear: String(expirationYear),
      cvv: String(cvv),
      billingAddress: { street: billingAddress.street, city: billingAddress.city, state: billingAddress.state, zip: billingAddress.zip },
      description: `${charge.company.name} - ${charge.projectName}`,
      invoice,
      customerId: charge.companyId,
      companyName: charge.company.name,
    });

    if (!payment.success) {
      await prisma.projectCharge.update({ where: { id: charge.id }, data: { status: 'UNPAID' } });
      claimedChargeId = null;
      await prisma.paymentTransaction.create({
        data: { companyId: charge.companyId, amount: charge.amount, status: 'FAILED', type: 'MANUAL', errorMessage: payment.error || payment.message || null, description: `Project: ${charge.projectName}`, invoice },
      });
      return NextResponse.json({ success: false, error: payment.error || 'Payment was declined', message: payment.message }, { status: 400 });
    }
    charged = true;

    const now = new Date();
    const updated = await prisma.projectCharge.update({
      where: { id: charge.id },
      data: { status: 'PAID', paidAt: now, paidByEmail: context.email, processorTransactionId: payment.transactionId || null, cardLast4: payment.last4 || null, cardType: payment.cardType || null },
    });

    try {
      await prisma.paymentTransaction.create({
        data: {
          companyId: charge.companyId,
          amount: charge.amount,
          status: 'SUCCESS',
          type: 'MANUAL',
          transactionId: payment.transactionId,
          authCode: payment.authCode,
          cardLast4: payment.last4,
          cardType: payment.cardType,
          description: `Project: ${charge.projectName}`,
          invoice,
        },
      });
      await prisma.revenueRecord.create({
        data: {
          transactionId: payment.transactionId || invoice,
          companyId: charge.companyId,
          consultantId: charge.company.consultantId,
          amount: charge.amount,
          paymentDate: now,
          paymentStatus: 'received',
          serviceType: 'project',
          subscriptionPlan: 'one_time',
          billingPeriodStart: now,
          billingPeriodEnd: now,
          notes: `Project payment - ${charge.projectName}`,
        },
      });
      await prisma.subscriptionEvent.create({
        data: { companyId: charge.companyId, eventType: 'project_charge_paid', newValue: charge.id, notes: `${charge.projectName}: $${charge.amount.toFixed(2)}`, createdBy: context.email },
      });
    } catch (recordError) {
      // The card is charged and the project is marked paid; only the ledger rows are missing.
      console.error('[project-payment] charged but failed to record ledger rows', { chargeId: charge.id, error: recordError instanceof Error ? recordError.message : recordError });
    }

    return NextResponse.json({
      success: true,
      charge: { id: updated.id, status: updated.status, paidAt: updated.paidAt, cardLast4: updated.cardLast4, cardType: updated.cardType },
      transactionId: payment.transactionId,
    });
  } catch (error) {
    if (claimedChargeId && !charged) {
      await prisma.projectCharge.update({ where: { id: claimedChargeId }, data: { status: 'UNPAID' } }).catch(() => undefined);
    }
    const message = error instanceof Error ? error.message : 'Payment failed';
    console.error('[project-payment] error', message);
    return NextResponse.json({ success: false, error: message }, { status: authErrorStatus(message) });
  }
}
