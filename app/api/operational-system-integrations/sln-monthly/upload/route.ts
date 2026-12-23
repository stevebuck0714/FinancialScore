import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import {
  getOperationalSystemConnection,
  saveOperationalSystemConnection,
} from '@/lib/operational/operational-system-connections';
import { publishConsolidatedFinancials } from '@/lib/real-estate/consolidated-financials';
import { isConsolidatedReportingCompany } from '@/lib/real-estate/consolidated-reporting-companies';
import {
  SLN_FILE_KIND_LABELS,
  SLN_MONTHLY_FINANCIALS_LABEL,
  SLN_MONTHLY_FINANCIALS_SOURCE_CODE,
  SlnUploadError,
  loadSlnMonthlyFiles,
} from '@/lib/real-estate/sln-monthly-upload';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_FILES = 12;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Loads the SLN monthly package from documents already uploaded to the company's
 * document library, then republishes the consolidated SLN + BGAH financials.
 */
export async function POST(request: NextRequest) {
  try {
    const context = await requireAuth();
    const body = asRecord(await request.json().catch(() => ({})));
    const companyId = String(body.companyId || '').trim();
    const month = String(body.month || '').trim();
    const documentIds = Array.isArray(body.documentIds)
      ? [...new Set(body.documentIds.map((id) => String(id || '').trim()).filter(Boolean))]
      : [];

    if (!companyId) return NextResponse.json({ ok: false, error: 'companyId is required' }, { status: 400 });
    if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ ok: false, error: 'Choose a valid month.' }, { status: 400 });
    if (!documentIds.length) return NextResponse.json({ ok: false, error: 'Choose the SLN files to upload.' }, { status: 400 });
    if (documentIds.length > MAX_FILES) return NextResponse.json({ ok: false, error: `Upload ${MAX_FILES} files or fewer at a time.` }, { status: 400 });

    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403 });

    const connection = await getOperationalSystemConnection(companyId, 'SPREADSHEET_UPLOAD', SLN_MONTHLY_FINANCIALS_SOURCE_CODE);
    if (!connection) {
      return NextResponse.json({ ok: false, error: `${SLN_MONTHLY_FINANCIALS_LABEL} is not enabled for this company.` }, { status: 400 });
    }
    const [existing] = await prisma.$queryRawUnsafe<Array<{ found: number }>>(
      `SELECT COUNT(*)::int AS found FROM "RealEstateFinancialLine" WHERE "companyId"=$1 AND "sourceEntity"='SLN'`,
      companyId,
    ).catch(() => [{ found: 0 }]);
    if (!existing?.found) {
      return NextResponse.json({ ok: false, error: 'This company does not report SLN financials.' }, { status: 400 });
    }

    const documents = await prisma.companyDocument.findMany({
      where: { companyId, id: { in: documentIds } },
      select: { id: true, originalFileName: true, blobUrl: true, contentType: true, sizeBytes: true },
    });
    if (documents.length !== documentIds.length) {
      return NextResponse.json({ ok: false, error: 'One or more uploaded files were not found for this company.' }, { status: 400 });
    }
    if (documents.some((document) => (document.sizeBytes || 0) > MAX_FILE_BYTES)) {
      return NextResponse.json({ ok: false, error: 'Each file must be 25 MB or smaller.' }, { status: 400 });
    }

    const files = [];
    for (const document of documents) {
      const response = await fetch(document.blobUrl);
      if (!response.ok) {
        return NextResponse.json({ ok: false, error: `Failed to read ${document.originalFileName} (${response.status}).` }, { status: 400 });
      }
      files.push({ fileName: document.originalFileName, contentType: document.contentType, data: await response.arrayBuffer() });
    }

    let loaded;
    try {
      loaded = await loadSlnMonthlyFiles({ companyId, files, month: month || null });
    } catch (error) {
      if (error instanceof SlnUploadError) return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
      throw error;
    }

    const loadedMonths = [...new Set(loaded.results.flatMap((result) => result.months))].sort();
    const anythingRead = loaded.results.some((result) => result.kind !== 'DOCUMENT_ONLY');
    const published = anythingRead && isConsolidatedReportingCompany(companyId)
      ? await publishConsolidatedFinancials(companyId, 'sln-monthly-upload')
      : null;
    const publishError = published && !published.ok && 'error' in published ? String(published.error) : null;
    const unmappedSlnAccounts = published && published.ok && 'unmappedSlnAccounts' in published ? Number(published.unmappedSlnAccounts) || 0 : 0;

    const [latest] = await prisma.$queryRawUnsafe<Array<{ month: string | null }>>(
      `SELECT to_char(MAX("periodEnd"),'YYYY-MM') AS month FROM "RealEstateFinancialLine" WHERE "companyId"=$1 AND "sourceEntity"='SLN' AND "reportType"='ACTIVITY'`,
      companyId,
    );
    const uploadedAt = new Date().toISOString();
    const fileResults = loaded.results.map((result) => {
      const document = documents.find((item) => item.originalFileName === result.fileName);
      return {
        documentId: document?.id || null,
        fileName: result.fileName,
        blobUrl: document?.blobUrl || null,
        kind: result.kind,
        kindLabel: SLN_FILE_KIND_LABELS[result.kind],
        months: result.months,
        detail: result.detail,
      };
    });
    const upload = {
      uploadedAt,
      uploadedByUserId: context.userId,
      month: month || null,
      months: loadedMonths,
      files: fileResults,
      published: published ? published.ok : null,
      publishError,
      unmappedSlnAccounts,
    };

    const metadata = asRecord(connection.connectionMetadata);
    const priorUploads = Array.isArray(metadata.slnMonthlyUploads) ? metadata.slnMonthlyUploads : [];
    await saveOperationalSystemConnection({
      companyId,
      provider: 'SPREADSHEET_UPLOAD',
      sourceCode: SLN_MONTHLY_FINANCIALS_SOURCE_CODE,
      status: 'ACTIVE',
      authType: connection.authType,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      tokenExpiresAt: connection.tokenExpiresAt,
      baseUrl: connection.baseUrl,
      lastSyncAt: new Date(),
      autoSync: false,
      syncFrequency: 'manual',
      connectionMetadata: {
        ...metadata,
        sourceLabel: SLN_MONTHLY_FINANCIALS_LABEL,
        slnMonthlyUploads: [upload, ...priorUploads].slice(0, 24),
      },
      errorMessage: publishError,
    });

    return NextResponse.json({ ok: true, companyId, loadedThrough: latest?.month || null, ...upload });
  } catch (error: any) {
    console.error('SLN monthly upload failed', error);
    return NextResponse.json({ ok: false, error: error?.message || `Failed to load ${SLN_MONTHLY_FINANCIALS_LABEL}` }, { status: 500 });
  }
}
