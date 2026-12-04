import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { readQboOperationalBackfill } from '@/lib/quickbooks-online/qbo-operational-metadata';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    await requireAuth();
    const searchParams = request.nextUrl.searchParams;
    const companyId = String(searchParams.get('companyId') || '').trim();

    if (!companyId) {
      return NextResponse.json({ error: 'Company ID is required' }, { status: 400 });
    }
    if (!(await validateCompanyAccess(companyId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Get connection from database
    const connection = await prisma.accountingConnection.findUnique({
      where: {
        companyId_platform: {
          companyId,
          platform: 'QUICKBOOKS',
        },
      },
      select: {
        id: true,
        status: true,
        lastSyncAt: true,
        tokenExpiresAt: true,
        autoSync: true,
        syncFrequency: true,
        errorMessage: true,
        createdAt: true,
        updatedAt: true,
        connectionMetadata: true,
      },
    });

    if (!connection) {
      return NextResponse.json({ 
        connected: false,
        status: 'NOT_CONNECTED'
      });
    }

    const { connectionMetadata, ...connectionStatus } = connection;
    return NextResponse.json({
      connected: true,
      ...connectionStatus,
      qboOperationalBackfill: readQboOperationalBackfill(connectionMetadata),
    });
  } catch (error) {
    console.error('QuickBooks status error:', error);
    return NextResponse.json(
      { error: 'Failed to check QuickBooks status' },
      { status: 500 }
    );
  }
}


