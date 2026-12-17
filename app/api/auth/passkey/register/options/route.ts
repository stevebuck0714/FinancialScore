import { NextRequest, NextResponse } from 'next/server';
import { generateRegistrationOptions } from '@simplewebauthn/server';
import prisma from '@/lib/prisma';
import { readSessionMfaState } from '@/lib/auth/mfa-session';
import {
  PASSKEY_RP_NAME,
  getPasskeyRelyingParty,
  listUserPasskeys,
  storePasskeyChallenge,
  toTransports,
} from '@/lib/passkeys';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { userId } = await request.json();
    const session = await readSessionMfaState(request, userId);
    if (!session.matches) {
      return NextResponse.json({ error: 'Sign in again to continue' }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, mfaEnabled: true, mfaSecret: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const { rpID } = getPasskeyRelyingParty(request);
    const existing = await listUserPasskeys(user.id, rpID);
    const hasAuthenticator = user.mfaEnabled && Boolean(user.mfaSecret);

    // A password alone may set up the first second factor, never add another one.
    if (session.mfaPending && (hasAuthenticator || existing.length > 0)) {
      return NextResponse.json(
        { error: 'Finish two-factor sign-in before adding a passkey' },
        { status: 403 }
      );
    }

    const options = await generateRegistrationOptions({
      rpName: PASSKEY_RP_NAME,
      rpID,
      userName: user.email,
      userDisplayName: user.name || user.email,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map((passkey) => ({
        id: passkey.credentialId,
        transports: toTransports(passkey.transports),
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    await storePasskeyChallenge(user.id, options.challenge);
    return NextResponse.json({ options });
  } catch (error) {
    console.error('Passkey registration options error:', error);
    return NextResponse.json({ error: 'Failed to start passkey setup' }, { status: 500 });
  }
}
