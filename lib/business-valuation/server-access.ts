import prisma from '@/lib/prisma';
import type { UserContext } from '@/lib/tenant-security';
import { BUSINESS_VALUATION_SECTION } from './access';

/**
 * Whether the signed-in user may use Business Valuation for this company. Company users need the section in
 * their access list; company admins, consultants, and site admins always may. Company access is checked separately.
 */
export async function canUseBusinessValuation(context: UserContext, companyId: string): Promise<boolean> {
  if (context.role !== 'USER') return true;
  const access = { companyRole: true, sidebarAccess: true } as const;
  const membership = await prisma.userCompanyAccess.findUnique({
    where: { userId_companyId: { userId: context.userId, companyId } },
    select: { ...access, user: { select: access } },
  });
  const legacyUser = membership ? null : await prisma.user.findUnique({ where: { id: context.userId }, select: access });
  const companyRole = String(membership?.companyRole || membership?.user?.companyRole || legacyUser?.companyRole || '').toLowerCase();
  if (companyRole === 'admin') return true;
  const sidebarAccess = membership?.sidebarAccess ?? membership?.user?.sidebarAccess ?? legacyUser?.sidebarAccess;
  return Array.isArray(sidebarAccess) && sidebarAccess.includes(BUSINESS_VALUATION_SECTION);
}
