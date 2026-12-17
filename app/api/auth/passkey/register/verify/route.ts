import { NextRequest, NextResponse } from 'next/server';
import { verifyRegistrationResponse } from '@simplewebauthn/server';
import prisma from '@/lib/prisma';
import { encryptBackupCodes, generateBackupCodes } from '@/lib/mfa';
import { markSessionMfaVerified, readSessionMfaState } from '@/lib/auth/mfa-session';
import { rememberDeviceOnResponse } from '@/lib/auth/remember-device';
import { auditMFAOperation } from '@/lib/audit-logger';
import { getRequestDeviceName } from '@/lib/trusted-device';
import { consumePasskeyChallenge, getPasskeyRelyingParty, listUserPasskeys } from '@/lib/passkeys';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const { userId, response: registrationResponse, rememberDevice, trustDurationDays } = await request.json();
    const session = await readSessionMfaState(request, userId);
    if (!session.matches) {
      return NextResponse.json({ error: 'Sign in again to continue' }, { status: 401 });
    }
    if (!registrationResponse) {
      return NextResponse.json({ error: 'Passkey response is required' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { company: true, primaryConsultant: true, consultantFirm: true },
    });
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const { rpID, origin } = getPasskeyRelyingParty(request);
    const existing = await listUserPasskeys(user.id, rpID);
    const hasAuthenticator = user.mfaEnabled && Boolean(user.mfaSecret);
    const isFirstMethod = !hasAuthenticator && existing.length === 0;

    if (session.mfaPending && !isFirstMethod) {
      return NextResponse.json(
        { error: 'Finish two-factor sign-in before adding a passkey' },
        { status: 403 }
      );
    }

    const expectedChallenge = await consumePasskeyChallenge(user.id);
    if (!expectedChallenge) {
      return NextResponse.json(
        { error: 'Passkey setup timed out. Please try again.' },
        { status: 400 }
      );
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: registrationResponse,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      });
    } catch (error) {
      console.error('Passkey registration verification failed:', error);
      return NextResponse.json({ error: 'Passkey could not be verified. Please try again.' }, { status: 400 });
    }

    if (!verification.verified || !verification.registrationInfo) {
      return NextResponse.json({ error: 'Passkey could not be verified. Please try again.' }, { status: 400 });
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    await prisma.passkey.create({
      data: {
        userId: user.id,
        credentialId: credential.id,
        publicKey: new Uint8Array(credential.publicKey),
        counter: BigInt(credential.counter),
        transports: credential.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        rpId: rpID,
        name: getRequestDeviceName(request),
      },
    });

    // Passkey-only users still need a way in when the passkey is unavailable.
    let backupCodes: string[] | undefined;
    if (isFirstMethod) {
      backupCodes = generateBackupCodes(10);
      await prisma.user.update({
        where: { id: user.id },
        data: { backupCodes: encryptBackupCodes(backupCodes) },
      });
    }

    await auditMFAOperation('MFA_ENABLED', user.id, true);

    const consultant = user.primaryConsultant || user.consultantFirm;
    const response = NextResponse.json({
      success: true,
      backupCodes,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        userType: user.userType,
        companyId: user.companyId,
        consultantId: consultant?.id || user.consultantId,
        isPrimaryContact: user.isPrimaryContact,
        consultantType: consultant?.type,
        consultantCompanyName: consultant?.companyName,
        mfaEnabled: true,
      },
    });

    if (session.mfaPending) {
      if (rememberDevice) {
        const failure = await rememberDeviceOnResponse(
          request,
          response,
          user,
          trustDurationDays,
          'Passkey setup succeeded, but trusted device could not be saved. Please try again.'
        );
        if (failure) return failure;
      }
      await markSessionMfaVerified(request, response, user.id);
    }

    return response;
  } catch (error) {
    console.error('Passkey registration error:', error);
    return NextResponse.json({ error: 'Failed to set up passkey' }, { status: 500 });
  }
}
