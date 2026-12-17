import { NextRequest, NextResponse } from 'next/server';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import prisma from '@/lib/prisma';
import { markSessionMfaVerified, rejectUnlessSessionUser } from '@/lib/auth/mfa-session';
import { rememberDeviceOnResponse } from '@/lib/auth/remember-device';
import { auditMFAOperation } from '@/lib/audit-logger';
import { consumePasskeyChallenge, getPasskeyRelyingParty, toTransports } from '@/lib/passkeys';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { userId, response: authenticationResponse, rememberDevice, trustDurationDays } = await request.json();
    const sessionMismatch = await rejectUnlessSessionUser(request, userId);
    if (sessionMismatch) return sessionMismatch;

    if (!authenticationResponse?.id) {
      return NextResponse.json({ error: 'Passkey response is required' }, { status: 400 });
    }

    const { rpID, origin } = getPasskeyRelyingParty(request);
    const passkey = await prisma.passkey.findFirst({
      where: { credentialId: authenticationResponse.id, userId, rpId: rpID },
    });
    const expectedChallenge = await consumePasskeyChallenge(userId);

    if (!passkey) {
      await auditMFAOperation('MFA_FAILED', userId, false);
      return NextResponse.json(
        { error: 'This passkey is not registered for your account on this site.' },
        { status: 401 }
      );
    }
    if (!expectedChallenge) {
      return NextResponse.json(
        { error: 'Passkey sign-in timed out. Please try again.' },
        { status: 400 }
      );
    }

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: authenticationResponse,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: Number(passkey.counter),
          transports: toTransports(passkey.transports),
        },
        requireUserVerification: false,
      });
    } catch (error) {
      console.error('Passkey authentication verification failed:', error);
      verification = null;
    }

    if (!verification?.verified) {
      await auditMFAOperation('MFA_FAILED', userId, false);
      return NextResponse.json({ error: 'Passkey could not be verified. Please try again.' }, { status: 401 });
    }

    await prisma.passkey.update({
      where: { id: passkey.id },
      data: {
        counter: BigInt(verification.authenticationInfo.newCounter),
        lastUsedAt: new Date(),
      },
    });

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { primaryConsultant: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    await auditMFAOperation('MFA_VERIFIED', user.id, true);

    const response = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        userType: user.userType,
        companyId: user.companyId,
        consultantId: user.primaryConsultant?.id || user.consultantId,
        consultantType: user.primaryConsultant?.type,
        consultantCompanyName: user.primaryConsultant?.companyName,
      },
    });

    if (rememberDevice) {
      const failure = await rememberDeviceOnResponse(
        request,
        response,
        user,
        trustDurationDays,
        'Passkey verified, but trusted device could not be saved. Please try again.'
      );
      if (failure) return failure;
    }

    await markSessionMfaVerified(request, response, user.id);
    return response;
  } catch (error) {
    console.error('Passkey authentication error:', error);
    return NextResponse.json({ error: 'Failed to verify passkey' }, { status: 500 });
  }
}
