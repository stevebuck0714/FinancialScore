import prisma from '@/lib/prisma';
import { cancelRecurringBilling } from '@/lib/usaepay';
import { startRetentionOnCancellation } from '@/lib/company-lifecycle';

export type ActiveBillingItem = {
  key: 'core' | 'dataRoom' | 'digitalPresence';
  label: string;
  plan: string | null;
  amount: number | null;
  usaepayBillingId: string;
  usaepayCustomerId: string | null;
};

export class CompanyBillingCancellationError extends Error {
  constructor(public readonly item: ActiveBillingItem, reason: string) {
    super(`Could not cancel ${item.label} billing in USAePay: ${reason}`);
  }
}

const ADD_ONS = [
  { key: 'dataRoom', label: 'Data Room' },
  { key: 'digitalPresence', label: 'Digital Presence' },
] as const;

const INACTIVE_STATUSES = new Set(['cancelled', 'canceled', 'expired']);

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

function numberOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Every USAePay recurring schedule still charging this company. */
export async function listActiveCompanyBilling(companyId: string): Promise<ActiveBillingItem[]> {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: {
      userDefinedAllocations: true,
      subscription: { select: { status: true, plan: true, amount: true, usaepayBillingId: true, usaepayCustomerId: true } },
    },
  });
  if (!company) return [];

  const items: ActiveBillingItem[] = [];
  const core = company.subscription;
  if (core?.usaepayBillingId && core.status !== 'CANCELED' && core.status !== 'EXPIRED') {
    items.push({
      key: 'core',
      label: 'Corelytics subscription',
      plan: core.plan || null,
      amount: numberOrNull(core.amount),
      usaepayBillingId: core.usaepayBillingId,
      usaepayCustomerId: core.usaepayCustomerId || null,
    });
  }

  const allocations = asRecord(company.userDefinedAllocations);
  for (const addOn of ADD_ONS) {
    const sub = asRecord(asRecord(allocations[addOn.key]).subscription);
    const billingId = String(sub.usaepayBillingId || '').trim();
    if (!billingId || INACTIVE_STATUSES.has(String(sub.status || '').toLowerCase())) continue;
    items.push({
      key: addOn.key,
      label: addOn.label,
      plan: sub.plan ? String(sub.plan) : null,
      amount: numberOrNull(sub.amount),
      usaepayBillingId: billingId,
      usaepayCustomerId: sub.usaepayCustomerId ? String(sub.usaepayCustomerId) : null,
    });
  }
  return items;
}

/**
 * Turn off every active USAePay schedule for the company and record it.
 * Throws CompanyBillingCancellationError on the first schedule USAePay refuses;
 * schedules cancelled before that point are still recorded as cancelled.
 */
export async function cancelCompanyBilling(companyId: string, cancelledBy: string): Promise<ActiveBillingItem[]> {
  const items = await listActiveCompanyBilling(companyId);
  const cancelled: ActiveBillingItem[] = [];
  try {
    for (const item of items) {
      const result = await cancelRecurringBilling(item.usaepayBillingId, item.usaepayCustomerId || undefined);
      if (!result.success) throw new CompanyBillingCancellationError(item, result.error || 'unknown error');
      cancelled.push(item);
    }
  } finally {
    if (cancelled.length > 0) await recordCancellations(companyId, cancelled, cancelledBy);
  }
  return cancelled;
}

async function recordCancellations(companyId: string, cancelled: ActiveBillingItem[], cancelledBy: string) {
  const now = new Date();

  if (cancelled.some((item) => item.key === 'core')) {
    await prisma.subscription.update({
      where: { companyId },
      data: { status: 'CANCELED', billingEndDate: now },
    });
    await prisma.company.update({ where: { id: companyId }, data: { subscriptionStatus: 'cancelled' } });
    await startRetentionOnCancellation(companyId, now);
  }

  const addOnKeys = cancelled.filter((item) => item.key !== 'core').map((item) => item.key);
  if (addOnKeys.length > 0) {
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { userDefinedAllocations: true } });
    const allocations = asRecord(company?.userDefinedAllocations);
    for (const key of addOnKeys) {
      const addOn = asRecord(allocations[key]);
      allocations[key] = {
        ...addOn,
        subscription: { ...asRecord(addOn.subscription), status: 'cancelled', cancelledAt: now.toISOString() },
      };
    }
    await prisma.company.update({ where: { id: companyId }, data: { userDefinedAllocations: allocations } });
  }

  await prisma.subscriptionEvent.createMany({
    data: cancelled.map((item) => ({
      companyId,
      eventType: 'cancelled',
      previousValue: item.usaepayBillingId,
      notes: `${item.label} billing cancelled in USAePay because the company was deleted`,
      createdBy: cancelledBy,
    })),
  });
}
