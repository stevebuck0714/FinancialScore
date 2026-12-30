import prisma from '@/lib/prisma';
import { requireAuth } from '@/lib/tenant-security';
import { BUSINESS_VALUATION_SECTION } from '@/lib/business-valuation/access';
import { isValuationBankStatementsEnabled } from '@/lib/valuation/bank-statements';
import { allowedQoeTabs, type QoeTabId } from './access';

const VALUATION_SECTION = 'valuation';

/** Company users are limited by their section access list; everyone else (admins, consultants, site admins) is not. */
async function loadCompanyUserAccess(companyId: string): Promise<{ limited: false } | { limited: true; sidebarAccess: unknown }> {
  const context = await requireAuth();
  if (context.role !== 'USER') return { limited: false };
  const access = { companyRole: true, sidebarAccess: true } as const;
  const membership = await prisma.userCompanyAccess.findUnique({
    where: { userId_companyId: { userId: context.userId, companyId } },
    select: { ...access, user: { select: access } },
  });
  const legacyUser = membership ? null : await prisma.user.findUnique({ where: { id: context.userId }, select: access });
  const companyRole = String(membership?.companyRole || membership?.user?.companyRole || legacyUser?.companyRole || '').toLowerCase();
  if (companyRole === 'admin') return { limited: false };
  return { limited: true, sidebarAccess: membership?.sidebarAccess ?? membership?.user?.sidebarAccess ?? legacyUser?.sidebarAccess };
}

/**
 * Whether the signed-in user may use a Quality of Earnings tab for this company. Only company users are
 * limited; company admins, consultants, and site admins see every tab. Company access is checked separately.
 */
export async function canUseQoeTab(companyId: string, tab: QoeTabId): Promise<boolean> {
  const access = await loadCompanyUserAccess(companyId);
  if (!access.limited) return true;
  return allowedQoeTabs(access.sidebarAccess).includes(tab);
}

/** Whether the signed-in user may use the Valuation section for this company. Company access is checked separately. */
export async function canUseValuation(companyId: string): Promise<boolean> {
  const access = await loadCompanyUserAccess(companyId);
  if (!access.limited) return true;
  return !Array.isArray(access.sidebarAccess) || access.sidebarAccess.includes(VALUATION_SECTION);
}

/**
 * Bank and credit-card statement loading is reachable from the Quality of Earnings tab, from Business Valuation
 * (always), or from the Valuation Bank Statements tab when a Site Admin has turned it on for the company. A
 * missing section list means full access, matching how the app shows the Valuation menu.
 */
export async function canLoadStatements(companyId: string, tab: 'bank-statements' | 'credit-card-review'): Promise<boolean> {
  const access = await loadCompanyUserAccess(companyId);
  if (!access.limited) return true;
  if (allowedQoeTabs(access.sidebarAccess).includes(tab)) return true;
  if (Array.isArray(access.sidebarAccess) && access.sidebarAccess.includes(BUSINESS_VALUATION_SECTION)) return true;
  if (Array.isArray(access.sidebarAccess) && !access.sidebarAccess.includes(VALUATION_SECTION)) return false;
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { userDefinedAllocations: true } });
  return isValuationBankStatementsEnabled(company?.userDefinedAllocations);
}
