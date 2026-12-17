import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  verifyTOTPWithDetails,
  verifyBackupCode,
  encryptHashedBackupCodes,
  resolveStoredMFASecret,
  encryptMFASecret,
} from '@/lib/mfa';
import { getAcceptedMfaAppScopes, getMfaAppScope } from '@/lib/mfa-app-scope';
import { markSessionMfaVerified, rejectUnlessSessionUser } from '@/lib/auth/mfa-session';
import { rememberDeviceOnResponse } from '@/lib/auth/remember-device';
import { getPasskeyRelyingParty } from '@/lib/passkeys';

export async function POST(request: NextRequest) {
  try {
    const appScope = getMfaAppScope(request);
    const acceptedAppScopes = getAcceptedMfaAppScopes(request);
    const { userId, token, isBackupCode, rememberDevice, trustDurationDays } = await request.json();

    const sessionMismatch = await rejectUnlessSessionUser(request, userId);
    if (sessionMismatch) return sessionMismatch;

    if (!userId || !token) {
      return NextResponse.json(
        { error: 'User ID and token are required' },
        { status: 400 }
      );
    }

    // Get user with relations
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        company: true,
        primaryConsultant: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    const mfaSecret = user.mfaEnabled ? user.mfaSecret : null;
    // Passkey-only users have no authenticator secret but still sign in with backup codes here.
    const hasPasskey =
      !mfaSecret &&
      (await prisma.passkey.count({
        where: { userId, rpId: getPasskeyRelyingParty(request).rpID },
      })) > 0;

    if (!mfaSecret && !(isBackupCode && hasPasskey)) {
      return NextResponse.json(
        { error: 'MFA is not enabled for this user' },
        { status: 400 }
      );
    }

    let isValid = false;
    let totpFailureReason: string | undefined;

    // Check if it's a backup code or TOTP token
    if (isBackupCode) {
      const result = user.backupCodes
        ? verifyBackupCode(token, user.backupCodes)
        : { valid: false, remainingCodes: [] as string[] };
      isValid = result.valid;

      if (isValid) {
        // Remove the used code so it cannot be replayed.
        await prisma.user.update({
          where: { id: userId },
          data: {
            backupCodes: encryptHashedBackupCodes(result.remainingCodes),
          },
        });
        if (result.remainingCodes.length === 0) {
          console.warn(`User ${userId} has used their last backup code`);
        }
      }
    } else if (mfaSecret) {
      // Verify TOTP token
      const verification = verifyTOTPWithDetails(token, mfaSecret, {
        expectedAppScope: appScope,
        acceptedAppScopes,
        allowLegacyScope: true,
      });
      isValid = verification.isValid;
      totpFailureReason = verification.reason;

      // Promote legacy/unscoped secrets to app-scoped secrets after successful verification.
      if (verification.isValid) {
        try {
          const parsed = resolveStoredMFASecret(mfaSecret);
          if (!parsed.appScope) {
            const scopedSecretPayload = JSON.stringify({
              version: 1,
              appScope,
              secret: parsed.secret,
            });
            await prisma.user.update({
              where: { id: userId },
              data: { mfaSecret: encryptMFASecret(scopedSecretPayload) },
            });
            console.log('✅ Upgraded legacy MFA secret to app-scoped payload', { userId, appScope });
          }
        } catch (scopeUpgradeError) {
          // Do not block login after successful verification.
          console.error('⚠️ Failed to upgrade MFA secret scope after successful verification:', scopeUpgradeError);
        }
      }
    }

    if (!isValid) {
      const errorMessage = isBackupCode
        ? 'Invalid backup code. Each code works only once.'
        : totpFailureReason === 'CLOCK_SKEW'
          ? 'Invalid verification code. Your device clock appears out of sync. Sync your phone time and try a fresh code.'
          : totpFailureReason === 'INVALID_FORMAT'
            ? 'Invalid verification code format. Enter a 6-digit code.'
          : totpFailureReason === 'APP_SCOPE_MISMATCH'
            ? 'Your MFA enrollment is linked to a different app scope. Contact support to update your MFA scope.'
            : 'Invalid verification code. Please use the latest code from your authenticator app and try again.';

      return NextResponse.json(
        { error: errorMessage },
        { status: 401 }
      );
    }

    // MFA verification successful
    console.log('✅ MFA verification successful, login complete');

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

    // Handle trusted device if requested
    if (rememberDevice) {
      const failure = await rememberDeviceOnResponse(
        request,
        response,
        user,
        trustDurationDays,
        'MFA verification passed, but trusted device could not be saved. Please try again.'
      );
      if (failure) return failure;
    }

    await markSessionMfaVerified(request, response, user.id);

    return response;
  } catch (error: any) {
    console.error('❌ MFA login error:', error);
    console.error('Error stack:', error?.stack);
    console.error('Error message:', error?.message);
    return NextResponse.json(
      { error: 'Failed to verify MFA code', details: error?.message || 'Unknown error' },
      { status: 500 }
    );
  }
}


















