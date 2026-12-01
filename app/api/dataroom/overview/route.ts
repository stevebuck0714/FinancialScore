import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth, validateCompanyAccess } from '@/lib/tenant-security';
import { DATAROOM_DEFAULT_FOLDERS } from '@/lib/dataroom/constants';
import { getDataRoomState, upsertDataRoomState } from '@/lib/dataroom/state';
import {
  applyDocumentPolicyOverrides,
  isCompanyAdminForDataRoom,
  resolveDataRoomCapabilities,
} from '@/lib/dataroom/access';
import { DATAROOM_COMPANY_QUOTA_BYTES, getCompanyDataRoomUsage, getUsageLevel } from '@/lib/dataroom/quota';
import { isPrivateBlobStorageConfigured } from '@/lib/dataroom/blob-storage';

function getDisplayName(name: string | null | undefined, email: string | null | undefined) {
  const trimmedName = String(name || '').trim();
  if (trimmedName) return trimmedName;
  const trimmedEmail = String(email || '').trim();
  if (trimmedEmail) {
    const beforeAt = trimmedEmail.split('@')[0]?.trim();
    if (beforeAt) return beforeAt;
    return trimmedEmail;
  }
  return 'Unknown';
}

export async function GET(request: NextRequest) {
  try {
    const context = await requireAuth();
    const { searchParams } = new URL(request.url);
    const companyId = String(searchParams.get('companyId') || '').trim();
    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400 });
    }

    const hasAccess = await validateCompanyAccess(companyId);
    if (!hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true, name: true, userDefinedAllocations: true },
    });
    if (!company) {
      return NextResponse.json({ error: 'Company not found' }, { status: 404 });
    }

    const docs = await prisma.dataRoomDocument.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        category: true,
        originalFileName: true,
        contentType: true,
        sizeBytes: true,
        createdAt: true,
        extractionStatus: true,
        uploadedBy: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    });

    let state = getDataRoomState(company.userDefinedAllocations);
    const isCompanyAdmin =
      context.role === 'SITEADMIN' ||
      context.role === 'CONSULTANT' ||
      (await isCompanyAdminForDataRoom(context.userId, companyId));
    const baseCapabilities = await resolveDataRoomCapabilities({
      userId: context.userId,
      role: context.role,
      companyId,
      userDefinedAllocations: company.userDefinedAllocations,
      isCompanyAdmin,
    });
    if (!baseCapabilities.view) {
      return NextResponse.json({ error: 'Forbidden: DataRoom view access required' }, { status: 403 });
    }

    const folders = state.folders;
    if (!Array.isArray(folders) || folders.length === 0) {
      // Older enabled companies can have DataRoom permissions/audit data but
      // no folder array. Repair that incomplete configuration on first load
      // instead of making the administrator disable and re-enable DataRoom.
      if (state.dataRoom.enabledByAdmin === true) {
        const userDefinedAllocations = upsertDataRoomState(company.userDefinedAllocations, {});
        await prisma.company.update({
          where: { id: companyId },
          data: { userDefinedAllocations },
        });
        state = getDataRoomState(userDefinedAllocations);
      }
    }
    if (!Array.isArray(state.folders) || state.folders.length === 0) {
      return NextResponse.json(
        { error: 'DataRoom folders are not configured for this company. Re-enable DataRoom to initialize defaults.' },
        { status: 409 },
      );
    }
    const indexMap = new Map<string, any>();
    for (const item of state.documentIndex) {
      if (item?.documentId) indexMap.set(String(item.documentId), item);
    }

    const configuredFolders = state.folders;
    const folderIds = new Set(configuredFolders.map((f: any) => String(f.id)));
    const fallbackFolderId = String(DATAROOM_DEFAULT_FOLDERS[0].id);
    const grouped = configuredFolders.map((f: any) => ({ ...f, documents: [] as any[] }));
    const groupedById = new Map<string, any>(grouped.map((f: any) => [String(f.id), f]));

    for (const doc of docs) {
      const idx = indexMap.get(doc.id);
      if (!idx) continue;
      const folderIdRaw = String(idx?.folderId || '');
      const folderId = folderIds.has(folderIdRaw) ? folderIdRaw : fallbackFolderId;
      const perDocBaseCaps = await resolveDataRoomCapabilities({
        userId: context.userId,
        role: context.role,
        companyId,
        userDefinedAllocations: company.userDefinedAllocations,
        folderId,
        documentId: doc.id,
        isCompanyAdmin,
      });
      const perDocCaps = applyDocumentPolicyOverrides(perDocBaseCaps, idx);
      if (!perDocCaps.view) continue;
      const target = groupedById.get(folderId);
      if (!target) continue;
      const history = Array.isArray(idx?.downloadHistory)
        ? idx.downloadHistory
            .map((h: any) => ({
              downloadedByName: h?.downloadedByName ? String(h.downloadedByName) : null,
              downloadedAt: h?.downloadedAt ? String(h.downloadedAt) : null,
            }))
            .filter((h: any) => h.downloadedByName || h.downloadedAt)
        : [];
      const viewHistory = Array.isArray(idx?.viewHistory)
        ? idx.viewHistory
            .map((h: any) => ({
              viewedByName: h?.viewedByName ? String(h.viewedByName) : null,
              viewedAt: h?.viewedAt ? String(h.viewedAt) : null,
            }))
            .filter((h: any) => h.viewedByName || h.viewedAt)
        : [];
      target.documents.push({
        id: doc.id,
        folderId,
        category: String(doc.category || 'OTHER'),
        originalFileName: doc.originalFileName,
        contentType: doc.contentType,
        sizeBytes: doc.sizeBytes,
        createdAt: doc.createdAt,
        extractionStatus: doc.extractionStatus,
        scanStatus: String(idx?.scanStatus || 'pending_scan'),
        uploadedByName: getDisplayName(doc.uploadedBy?.name, doc.uploadedBy?.email),
        lastDownloadedByName: idx?.lastDownloadedByName ? String(idx.lastDownloadedByName) : null,
        lastDownloadedAt: idx?.lastDownloadedAt ? String(idx.lastDownloadedAt) : null,
        downloadHistory: history,
        lastViewedByName: idx?.lastViewedByName ? String(idx.lastViewedByName) : null,
        lastViewedAt: idx?.lastViewedAt ? String(idx.lastViewedAt) : null,
        viewHistory,
        canDownload: perDocCaps.download,
        canManage: perDocCaps.manage,
      });
    }

    // Keep each folder list in chronological order (oldest -> newest).
    for (const folder of grouped) {
      folder.documents.sort(
        (a: any, b: any) =>
          new Date(a?.createdAt || 0).getTime() - new Date(b?.createdAt || 0).getTime()
      );
    }

    const usedBytes = await getCompanyDataRoomUsage(companyId);
    const quotaBytes = DATAROOM_COMPANY_QUOTA_BYTES;
    const remainingBytes = Math.max(0, quotaBytes - usedBytes);
    const usageLevel = getUsageLevel(usedBytes, quotaBytes);

    return NextResponse.json({
      company: { id: company.id, name: company.name },
      enabledByAdmin: Boolean(state.dataRoom.enabledByAdmin),
      subscription: state.subscription,
      capabilities: baseCapabilities,
      storage: {
        usedBytes,
        quotaBytes,
        remainingBytes,
        usagePct: quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0,
        level: usageLevel,
        privateStorage: isPrivateBlobStorageConfigured(),
      },
      folders: grouped,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to load DataRoom overview' }, { status: 500 });
  }
}

