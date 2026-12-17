import type { NextRequest } from 'next/server';
import type { AuthenticatorTransportFuture } from '@simplewebauthn/server';
import prisma from '@/lib/prisma';
import { requestHostname } from '@/lib/mfa-app-scope';

export const PASSKEY_RP_NAME = 'Corelytics';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Passkeys are bound to the exact host the user signed in on, so staging and production keep separate passkeys. */
export function getPasskeyRelyingParty(request: NextRequest): { rpID: string; origin: string } {
  const host = requestHostname(request).toLowerCase();
  const rpID = host.replace(/:\d+$/, '');
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || request.nextUrl.protocol.replace(':', '') || 'https';
  return { rpID, origin: `${proto}://${host}` };
}

export async function storePasskeyChallenge(userId: string, challenge: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: {
      webauthnChallenge: challenge,
      webauthnChallengeExpires: new Date(Date.now() + CHALLENGE_TTL_MS),
    },
  });
}

/** Returns the pending challenge and clears it so it can only be answered once. */
export async function consumePasskeyChallenge(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { webauthnChallenge: true, webauthnChallengeExpires: true },
  });
  if (!user?.webauthnChallenge) return null;

  const cleared = await prisma.user.updateMany({
    where: { id: userId, webauthnChallenge: user.webauthnChallenge },
    data: { webauthnChallenge: null, webauthnChallengeExpires: null },
  });
  if (cleared.count === 0) return null;
  if (!user.webauthnChallengeExpires || user.webauthnChallengeExpires < new Date()) return null;
  return user.webauthnChallenge;
}

export async function listUserPasskeys(userId: string, rpID: string) {
  return prisma.passkey.findMany({
    where: { userId, rpId: rpID },
    orderBy: { createdAt: 'asc' },
  });
}

export function toTransports(values: string[]): AuthenticatorTransportFuture[] {
  return values as AuthenticatorTransportFuture[];
}
