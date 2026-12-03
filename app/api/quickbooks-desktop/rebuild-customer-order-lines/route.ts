import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireSiteAdminAuthorizedInforCompany } from '@/lib/infor-m3/route-guards';
import { isQuickBooksDesktopFamily } from '@/lib/quickbooks-desktop/family';
import {
  loadStoredQbdRecords,
  saveQuickBooksDesktopCustomerOrderLineSnapshots,
} from '@/lib/quickbooks-desktop/operational-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function parseDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return '';
  return Number.isNaN(new Date(`${trimmed}T00:00:00.000Z`).getTime()) ? '' : trimmed;
}

/**
 * Rebuilds the QBD-owned daily order lines from saved InvoiceQuery pages.
 * It does not call QuickBooks or modify any rows owned by other connectors.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const { companyId } = await requireSiteAdminAuthorizedInforCompany(request, body);
    const endDate = parseDate(body?.endDate);
    if (!endDate) {
      return NextResponse.json({ ok: false, error: 'endDate is required (YYYY-MM-DD).' }, { status: 400 });
    }

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { accountingSystem: true },
    });
    if (!isQuickBooksDesktopFamily(company?.accountingSystem)) {
      return NextResponse.json(
        { ok: false, error: 'Company is not configured for QuickBooks Desktop/Enterprise.' },
        { status: 400 },
      );
    }

    const invoices = await loadStoredQbdRecords(companyId, 'InvoiceQuery', endDate);
    if (invoices.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'No saved QBD InvoiceQuery records are available through this date.' },
        { status: 400 },
      );
    }

    const recordsCreated = await saveQuickBooksDesktopCustomerOrderLineSnapshots(companyId, {
      asOfDate: endDate,
      __qbdInvoices: invoices,
    });
    return NextResponse.json({
      ok: true,
      success: true,
      companyId,
      endDate,
      invoiceRecordsRead: invoices.length,
      customerOrderLinesCreated: recordsCreated,
    });
  } catch (error) {
    console.error('[quickbooks-desktop/rebuild-customer-order-lines] failed', error);
    return NextResponse.json(
      {
        ok: false,
        success: false,
        error: error instanceof Error ? error.message : 'Failed to rebuild QuickBooks Desktop customer order lines.',
      },
      { status: 500 },
    );
  }
}
