import { NextResponse, type NextRequest } from 'next/server';
import { createTrustedDevice, getTrustDurationDays } from '@/lib/trusted-device';
import { sendTrustedDeviceNotification } from '@/lib/email';
import { getMfaDeviceCookieName, getMfaDeviceCookieOptions } from '@/lib/mfa-device-cookie';

/**
 * Saves the current browser as a trusted device after a successful second factor
 * and sets its cookie on `response`. Returns an error response if it could not be saved.
 */
export async function rememberDeviceOnResponse(
  request: NextRequest,
  response: NextResponse,
  user: { id: string; email: string; name: string },
  requestedTrustDurationDays: number | undefined,
  failureMessage: string,
): Promise<NextResponse | null> {
  try {
    const { token: deviceToken, device, trustDurationDays } =
      await createTrustedDevice(user.id, request, requestedTrustDurationDays);
    const trustDuration = trustDurationDays || getTrustDurationDays();

    response.cookies.set(
      getMfaDeviceCookieName(user.id),
      deviceToken,
      getMfaDeviceCookieOptions(request, trustDuration * 24 * 60 * 60)
    );

    const baseUrl = process.env.NEXTAUTH_URL || 'http://localhost:3000';
    sendTrustedDeviceNotification({
      to: user.email,
      userName: user.name,
      deviceName: device.deviceName,
      ipAddress: device.ipAddress || 'Unknown',
      timestamp: device.createdAt,
      trustDurationDays: trustDuration,
      manageDevicesLink: `${baseUrl}/settings/security`,
    }).catch((err) => {
      console.error('⚠️ Failed to send trusted device email notification:', err);
    });
    return null;
  } catch (error: any) {
    console.error('❌ Trusted device persistence failed:', error);
    return NextResponse.json(
      {
        error: failureMessage,
        code: 'TRUSTED_DEVICE_SAVE_FAILED',
        details: error?.message || 'Unknown trusted-device error',
      },
      { status: 500 }
    );
  }
}
