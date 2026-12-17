import { NextRequest, NextResponse } from 'next/server';
import { generateAuthenticationOptions } from '@simplewebauthn/server';
import prisma from '@/lib/prisma';
import { rejectUnlessSessionUser } from '@/lib/auth/mfa-session';
import { getPasskeyRelyingParty, listUserPasskeys, storePasskeyChallenge, toTransports } from '@/lib/passkeys';

export const runtime = 'nodejs';

/** Tells the sign-in screen which second-factor methods this user has, with a fresh passkey challenge when they have one. */
export async function POST(request: NextRequest) {
  try {
    const { userId } = await request.json();
    const sessionMismatch = await rejectUnlessSessionUser(request, userId);
    if (sessionMismatch) return sessionMismatch;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, mfaEnabled: true, mfaSecret: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const hasAuthenticator = user.mfaEnabled && Boolean(user.mfaSecret);
    const { rpID } = getPasskeyRelyingParty(request);
    const passkeys = await listUserPasskeys(user.id, rpID);
    if (passkeys.length === 0) {
      return NextResponse.json({ passkeyAvailable: false, hasAuthenticator });
    }

    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: passkeys.map((passkey) => ({
        id: passkey.credentialId,
        transports: toTransports(passkey.transports),
      })),
      userVerification: 'preferred',
    });
    await storePasskeyChallenge(user.id, options.challenge);

    return NextResponse.json({ passkeyAvailable: true, hasAuthenticator, options });
  } catch (error) {
    console.error('Passkey authentication options error:', error);
    return NextResponse.json({ error: 'Failed to start passkey sign-in' }, { status: 500 });
  }
}
