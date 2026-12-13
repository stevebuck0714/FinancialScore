import { NextRequest, NextResponse } from 'next/server';
import { del, put } from '@vercel/blob';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/tenant-security';

const MAX_LOGO_SIZE_BYTES = 2 * 1024 * 1024;
const LOGO_CONTENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function extensionFor(contentType: string) {
  return {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
  }[contentType] || 'img';
}

async function requireSiteAdmin() {
  const user = await requireAuth();
  if (String(user.role || '').toUpperCase() !== 'SITEADMIN') {
    throw new Error('Forbidden: Site Administrator access required');
  }
}

const MIGRATION_PENDING = 'Consultant logos are unavailable until the add_consultant_logo database migration is deployed';

async function hasLogoColumns(): Promise<boolean> {
  const fields = (prisma as any)?._runtimeDataModel?.models?.Consultant?.fields as Array<{ name?: string }> | undefined;
  if (fields?.length && !fields.some((field) => field?.name === 'logoPathname')) return false;
  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>`
    SELECT EXISTS(
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'Consultant' AND column_name = 'logoPathname'
    ) AS "exists"
  `;
  return rows[0]?.exists === true;
}

function errorResponse(error: any, fallback: string) {
  const message = String(error?.message || fallback);
  const status = message.startsWith('Forbidden') ? 403 : message.startsWith('Unauthorized') ? 401 : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireSiteAdmin();
    const { id: consultantId } = await params;
    const formData = await request.formData();
    const file = formData.get('logo');

    if (!consultantId || !(file instanceof File)) {
      return NextResponse.json({ error: 'A consultant logo file is required' }, { status: 400 });
    }
    if (!LOGO_CONTENT_TYPES.has(file.type)) {
      return NextResponse.json({ error: 'Use a PNG, JPG, WebP, or GIF logo file' }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_LOGO_SIZE_BYTES) {
      return NextResponse.json({ error: 'Logo files must be between 1 byte and 2 MB' }, { status: 400 });
    }
    if (!(await hasLogoColumns())) return NextResponse.json({ error: MIGRATION_PENDING }, { status: 409 });

    const consultant = await prisma.consultant.findUnique({
      where: { id: consultantId },
      select: { logoPathname: true },
    });
    if (!consultant) return NextResponse.json({ error: 'Consultant not found' }, { status: 404 });

    const blob = await put(`consultant-logos/${consultantId}/logo.${extensionFor(file.type)}`, file, {
      access: 'public',
      addRandomSuffix: true,
      contentType: file.type,
    });
    const updated = await prisma.consultant.update({
      where: { id: consultantId },
      data: { logoUrl: blob.url, logoPathname: blob.pathname },
      select: { id: true, logoUrl: true },
    });

    const previousPathname = String(consultant.logoPathname || '').trim();
    if (previousPathname && previousPathname !== blob.pathname) {
      void del(previousPathname).catch(() => undefined);
    }
    return NextResponse.json({ success: true, consultant: updated });
  } catch (error: any) {
    return errorResponse(error, 'Unable to upload consultant logo');
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireSiteAdmin();
    const { id: consultantId } = await params;
    if (!(await hasLogoColumns())) return NextResponse.json({ error: MIGRATION_PENDING }, { status: 409 });
    const consultant = await prisma.consultant.findUnique({
      where: { id: consultantId },
      select: { logoPathname: true },
    });
    if (!consultant) return NextResponse.json({ error: 'Consultant not found' }, { status: 404 });

    const updated = await prisma.consultant.update({
      where: { id: consultantId },
      data: { logoUrl: null, logoPathname: null },
      select: { id: true, logoUrl: true },
    });
    const previousPathname = String(consultant.logoPathname || '').trim();
    if (previousPathname) {
      await del(previousPathname).catch(() => undefined);
    }
    return NextResponse.json({ success: true, consultant: updated });
  } catch (error: any) {
    return errorResponse(error, 'Unable to remove consultant logo');
  }
}
