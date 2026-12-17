import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/tenant-security';
import { auditForbiddenAccess, auditMFAOperation } from '@/lib/audit-logger';

export const dynamic = 'force-dynamic';

async function requireSiteAdmin(action: string): Promise<NextResponse | null> {
  const context = await requireAuth();
  if (context.role === 'SITEADMIN') return null;
  await auditForbiddenAccess('User', 'mfa', action);
  return NextResponse.json({ error: 'Forbidden: Site admin access required' }, { status: 403 });
}

async function loadMfaStatus(email: string) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      name: true,
      email: true,
      mfaEnabled: true,
      mfaSecret: true,
      _count: {
        select: {
          passkeys: true,
          trustedDevices: { where: { isActive: true, expiresAt: { gt: new Date() } } },
        },
      },
    },
  });
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    hasAuthenticator: user.mfaEnabled && Boolean(user.mfaSecret),
    passkeyCount: user._count.passkeys,
    trustedDeviceCount: user._count.trustedDevices,
  };
}

/** GET /api/siteadmin/mfa-reset?email= — a user's current sign-in methods. */
export async function GET(request: NextRequest) {
  try {
    const forbidden = await requireSiteAdmin('VIEW_MFA_STATUS');
    if (forbidden) return forbidden;

    const email = String(request.nextUrl.searchParams.get('email') || '').trim().toLowerCase();
    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }
    const status = await loadMfaStatus(email);
    if (!status) {
      return NextResponse.json({ error: 'No user with that email' }, { status: 404 });
    }
    return NextResponse.json({ user: status });
  } catch (error) {
    console.error('MFA status lookup error:', error);
    return NextResponse.json({ error: 'Failed to look up user' }, { status: 500 });
  }
}

/**
 * POST /api/siteadmin/mfa-reset { email }
 * Removes the user's authenticator app, passkeys, backup codes, and trusted devices
 * so they set up two-factor sign-in again at their next login.
 */
export async function POST(request: NextRequest) {
  try {
    const forbidden = await requireSiteAdmin('RESET_MFA');
    if (forbidden) return forbidden;

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const email = String(body.email || '').trim().toLowerCase();
    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }
    const status = await loadMfaStatus(email);
    if (!status) {
      return NextResponse.json({ error: 'No user with that email' }, { status: 404 });
    }

    await prisma.$transaction([
      prisma.passkey.deleteMany({ where: { userId: status.id } }),
      prisma.trustedDevice.updateMany({
        where: { userId: status.id, isActive: true },
        data: { isActive: false },
      }),
      prisma.user.update({
        where: { id: status.id },
        data: {
          mfaEnabled: false,
          mfaSecret: null,
          backupCodes: null,
          webauthnChallenge: null,
          webauthnChallengeExpires: null,
        },
      }),
    ]);

    await auditMFAOperation('MFA_DISABLED', status.id, true);

    return NextResponse.json({
      success: true,
      user: { ...status, hasAuthenticator: false, passkeyCount: 0, trustedDeviceCount: 0 },
    });
  } catch (error) {
    console.error('MFA reset error:', error);
    return NextResponse.json({ error: 'Failed to reset MFA' }, { status: 500 });
  }
}
