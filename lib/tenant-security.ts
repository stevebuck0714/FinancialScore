import { headers } from 'next/headers'
import prisma from './prisma'
import { ensureLegacyCompanyAccess } from './user-company-access'
import { getInactiveCompanyIds, isCompanyInactive } from './company-lifecycle'

async function withoutInactiveCompanies(companyIds: string[]): Promise<string[]> {
  const inactive = await getInactiveCompanyIds(companyIds)
  return companyIds.filter((id) => !inactive.has(id))
}

/**
 * Tenant Security & Authorization Helpers
 * 
 * These functions enforce multi-tenant data isolation and prevent
 * cross-tenant data access in API routes.
 */

export interface UserContext {
  userId: string
  email: string
  role: 'SITEADMIN' | 'CONSULTANT' | 'USER'
  companyId: string | null
  consultantId: string | null
  companyRole?: string | null
  isPrimaryContact?: boolean
}

const DEV_AUTH_BYPASS_ENABLED =
  process.env.NODE_ENV !== 'production' &&
  process.env.DISABLE_AUTH_SIGNIN === '1'

function normalizeRole(value: string | null): UserContext['role'] | null {
  if (!value) return null
  const normalized = value.trim().toUpperCase()
  if (normalized === 'SITEADMIN' || normalized === 'CONSULTANT' || normalized === 'USER') {
    return normalized
  }
  return null
}

function getUserCompanyAccessDelegate():
  | {
      findUnique: (...args: unknown[]) => Promise<unknown>;
      findMany: (...args: unknown[]) => Promise<unknown[]>;
    }
  | null {
  const delegate = (prisma as unknown as Record<string, unknown>).userCompanyAccess as Record<string, unknown> | undefined
  if (!delegate) return null
  if (typeof delegate.findUnique !== 'function' || typeof delegate.findMany !== 'function') return null
  return delegate as unknown as {
    findUnique: (...args: unknown[]) => Promise<unknown>;
    findMany: (...args: unknown[]) => Promise<unknown[]>;
  }
}

/**
 * The fs_active_company cookie is client-controlled, so it is only honored
 * when the user is actually allowed into that company. Otherwise the user's
 * home company (from the signed session) is used.
 */
async function resolveVerifiedCompanyId(params: {
  userId: string
  role: UserContext['role']
  consultantId: string | null
  isPrimaryContact: boolean
  activeCompanyId: string | null
  homeCompanyId: string | null
}): Promise<string | null> {
  const activeCompanyId = String(params.activeCompanyId || '').trim()
  const homeCompanyId = String(params.homeCompanyId || '').trim() || null
  if (!activeCompanyId || activeCompanyId === homeCompanyId) return homeCompanyId

  if (params.role === 'SITEADMIN') return activeCompanyId

  const userCompanyAccess = getUserCompanyAccessDelegate()
  if (userCompanyAccess) {
    const membership = await userCompanyAccess.findUnique({
      where: {
        userId_companyId: {
          userId: params.userId,
          companyId: activeCompanyId,
        },
      },
      select: { id: true },
    })
    if (membership) return activeCompanyId
  }

  if (params.role === 'CONSULTANT' && params.isPrimaryContact && params.consultantId) {
    const company = await prisma.company.findUnique({
      where: { id: activeCompanyId },
      select: { consultantId: true },
    })
    if (company?.consultantId === params.consultantId) return activeCompanyId
  }

  return homeCompanyId
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

async function isMutatingRequest(): Promise<boolean> {
  try {
    const method = (await headers()).get('x-request-method')
    return MUTATING_METHODS.has(String(method || '').toUpperCase())
  } catch {
    return false
  }
}

function membershipCompanyIds(rows: unknown[]): string[] {
  return rows
    .map((row) => {
      if (!row || typeof row !== 'object') return ''
      const companyId = (row as Record<string, unknown>).companyId
      return String(companyId || '').trim()
    })
    .filter(Boolean)
}

/**
 * Get the current authenticated user's context from request headers
 * Headers are set by proxy.ts after validating JWT token
 */
export async function getUserContext(): Promise<UserContext | null> {
  if (DEV_AUTH_BYPASS_ENABLED) {
    return {
      userId: 'dev-bypass-user',
      email: 'dev-bypass@localhost',
      role: 'SITEADMIN',
      companyId: null,
      consultantId: null,
    }
  }

  const headersList = await headers()
  
  const userIdHeader = headersList.get('x-user-id')
  const emailHeader = headersList.get('x-user-email')
  const roleFromHeader = normalizeRole(headersList.get('x-user-role'))
  const activeCompanyId = headersList.get('x-active-company-id')
  const companyIdFromHeader = headersList.get('x-company-id')
  const consultantIdFromHeader = headersList.get('x-consultant-id')

  let userId = userIdHeader
  let email = emailHeader
  let role = roleFromHeader
  let companyId = companyIdFromHeader
  let consultantId = consultantIdFromHeader

  // Older JWTs can omit id and/or role. Hydrate from DB so site admins are
  // not treated as users with zero company access.
  if ((!userId || !email || !role) && (userId || email)) {
    const user = userId
      ? await prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            email: true,
            role: true,
            companyId: true,
            consultantId: true,
            isPrimaryContact: true,
          },
        })
      : await prisma.user.findUnique({
          where: { email: String(email).toLowerCase().trim() },
          select: {
            id: true,
            email: true,
            role: true,
            companyId: true,
            consultantId: true,
            isPrimaryContact: true,
          },
        })

    if (!user) {
      return null
    }

    userId = userId || user.id
    email = email || user.email
    role = role || normalizeRole(user.role || null)
    companyId = companyId || user.companyId || null
    consultantId = consultantId || user.consultantId || null
    const isPrimaryContact = user.isPrimaryContact
    if (!role) {
      return null
    }
    return {
      userId,
      email,
      role,
      companyId: await resolveVerifiedCompanyId({
        userId,
        role,
        consultantId: consultantId || null,
        isPrimaryContact: Boolean(isPrimaryContact),
        activeCompanyId,
        homeCompanyId: companyId || null,
      }),
      consultantId: consultantId || null,
      isPrimaryContact,
    }
  }

  if (!userId || !email || !role) {
    return null
  }
  
  const isPrimaryContact =
    role === 'CONSULTANT'
      ? (await prisma.user.findUnique({
          where: { id: userId },
          select: { isPrimaryContact: true },
        }))?.isPrimaryContact ?? false
      : false

  return {
    userId,
    email,
    role,
    companyId: await resolveVerifiedCompanyId({
      userId,
      role,
      consultantId: consultantId || null,
      isPrimaryContact,
      activeCompanyId,
      homeCompanyId: companyId || null,
    }),
    consultantId: consultantId || null,
    isPrimaryContact,
  }
}

/**
 * Require user context or throw 401
 */
export async function requireAuth(): Promise<UserContext> {
  const context = await getUserContext()
  
  if (!context) {
    throw new Error('Unauthorized: Authentication required')
  }
  
  return context
}

/**
 * Check if user has site admin role
 */
export async function isSiteAdmin(): Promise<boolean> {
  const context = await getUserContext()
  return context?.role === 'SITEADMIN'
}

/**
 * Validate that the current user has access to a specific company
 * 
 * Access rules:
 * - Site admins can access any company
 * - Consultants can access their own companies
 * - Users can only access their own company
 */
export async function validateCompanyAccess(targetCompanyId: string): Promise<boolean> {
  const context = await getUserContext()
  
  if (!context) {
    return false
  }
  
  // Site admins have access to everything
  if (context.role === 'SITEADMIN') {
    return true
  }

  if (await isCompanyInactive(targetCompanyId)) {
    return false
  }
  
  // Users can only access their own company
  if (context.role === 'USER') {
    if (context.companyId === targetCompanyId) return true
    // Writes must target the active company, so a stale tab still showing a
    // previously opened company cannot save into it after a switch.
    if (await isMutatingRequest()) return false
    await ensureLegacyCompanyAccess(context.userId)
    const userCompanyAccess = getUserCompanyAccessDelegate()
    if (!userCompanyAccess) return false
    const membership = await userCompanyAccess.findUnique({
      where: {
        userId_companyId: {
          userId: context.userId,
          companyId: targetCompanyId,
        },
      },
      select: { id: true },
    })
    return Boolean(membership)
  }
  
  // Only a firm's primary contact has portfolio-wide access. Other
  // consultants must be explicitly assigned through UserCompanyAccess.
  if (context.role === 'CONSULTANT' && context.consultantId) {
    const company = await prisma.company.findUnique({
      where: { id: targetCompanyId },
      select: { consultantId: true }
    })
    if (context.isPrimaryContact && company?.consultantId === context.consultantId) {
      return true
    }
    await ensureLegacyCompanyAccess(context.userId)
    const userCompanyAccess = getUserCompanyAccessDelegate()
    if (!userCompanyAccess) return false
    const membership = await userCompanyAccess.findUnique({
      where: {
        userId_companyId: {
          userId: context.userId,
          companyId: targetCompanyId,
        },
      },
      select: { id: true },
    })
    return Boolean(membership)
  }
  
  return false
}

/**
 * Validate that the current user has access to a specific consultant
 */
export async function validateConsultantAccess(targetConsultantId: string): Promise<boolean> {
  const context = await getUserContext()
  
  if (!context) {
    return false
  }
  
  // Site admins have access to everything
  if (context.role === 'SITEADMIN') {
    return true
  }
  
  // Consultants can only access their own data
  if (context.role === 'CONSULTANT') {
    return context.consultantId === targetConsultantId
  }
  
  // Regular users cannot access consultant data
  return false
}

/**
 * Validate that the current user has access to a specific user record
 */
export async function validateUserAccess(targetUserId: string): Promise<boolean> {
  const context = await getUserContext()
  
  if (!context) {
    return false
  }
  
  // Site admins have access to everything
  if (context.role === 'SITEADMIN') {
    return true
  }
  
  // Users can access their own record
  if (context.userId === targetUserId) {
    return true
  }
  
  // Consultants can access users in their companies
  if (context.role === 'CONSULTANT' && context.consultantId) {
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { consultantId: true, companyId: true }
    })
    
    if (targetUser?.consultantId === context.consultantId) {
      return true
    }
    
    // Also check if user belongs to one of consultant's companies
    if (targetUser?.companyId) {
      const company = await prisma.company.findUnique({
        where: { id: targetUser.companyId },
        select: { consultantId: true }
      })
      
      return company?.consultantId === context.consultantId
    }
  }
  
  // Users in same company can access each other (e.g., for team features)
  if (context.role === 'USER') {
    await ensureLegacyCompanyAccess(context.userId)
    const userCompanyAccess = getUserCompanyAccessDelegate()
    const myMemberships = userCompanyAccess
      ? await userCompanyAccess.findMany({
          where: { userId: context.userId },
          select: { companyId: true },
        })
      : []
    const myCompanyIds = new Set(membershipCompanyIds(myMemberships))
    if (context.companyId) myCompanyIds.add(context.companyId)

    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { companyId: true, id: true }
    })
    if (!targetUser) return false

    const targetMemberships = userCompanyAccess
      ? await userCompanyAccess.findMany({
          where: { userId: targetUser.id },
          select: { companyId: true },
        })
      : []
    const targetCompanyIds = new Set(membershipCompanyIds(targetMemberships))
    if (targetUser.companyId) targetCompanyIds.add(targetUser.companyId)

    for (const companyId of myCompanyIds) {
      if (targetCompanyIds.has(companyId)) return true
    }
    return false
  }
  
  return false
}

/**
 * Require site admin role or throw 403
 */
export async function requireSiteAdmin(): Promise<UserContext> {
  const context = await requireAuth()
  
  if (context.role !== 'SITEADMIN') {
    throw new Error('Forbidden: Site admin access required')
  }
  
  return context
}

/**
 * Require company access or throw 403
 */
export async function requireCompanyAccess(companyId: string): Promise<UserContext> {
  const context = await requireAuth()
  
  const hasAccess = await validateCompanyAccess(companyId)
  
  if (!hasAccess) {
    throw new Error('Forbidden: Access to this company denied')
  }
  
  return context
}

/**
 * Resolve a user's company-scoped role for one company.
 * Membership rows are preferred; legacy User.companyRole only applies when the
 * legacy User.companyId points at the same company.
 */
export async function getCompanyRoleForUser(userId: string, companyId: string): Promise<string | null> {
  const targetCompanyId = String(companyId || '').trim()
  if (!userId || !targetCompanyId) return null

  await ensureLegacyCompanyAccess(userId)

  const userCompanyAccess = getUserCompanyAccessDelegate()
  const membership = userCompanyAccess
    ? await userCompanyAccess.findUnique({
        where: {
          userId_companyId: {
            userId,
            companyId: targetCompanyId,
          },
        },
        select: { companyRole: true },
      })
    : null

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { companyId: true, companyRole: true },
  })

  const membershipRole =
    membership && typeof membership === 'object'
      ? String((membership as { companyRole?: unknown }).companyRole || '').trim().toLowerCase()
      : ''
  if (membershipRole) return membershipRole

  if (user?.companyId === targetCompanyId) {
    const legacyRole = String(user.companyRole || '').trim().toLowerCase()
    if (legacyRole) return legacyRole
  }

  return null
}

export async function isCompanyAdminForCompany(userId: string, companyId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isExternal: true },
  })
  // External users never get company-admin rights, whatever their membership row says.
  if (user?.isExternal) return false
  return (await getCompanyRoleForUser(userId, companyId)) === 'admin'
}

/**
 * Get companies that the current user has access to (for filtering queries)
 */
export async function getAccessibleCompanyIds(): Promise<string[]> {
  const context = await getUserContext()
  
  if (!context) {
    return []
  }
  
  // Site admins have access to all companies
  if (context.role === 'SITEADMIN') {
    const companies = await prisma.company.findMany({
      select: { id: true }
    })
    return companies.map(c => c.id)
  }
  
  // Primary contacts have portfolio-wide access; other consultants have only
  // their explicitly assigned companies.
  if (context.role === 'CONSULTANT' && context.consultantId) {
    await ensureLegacyCompanyAccess(context.userId)
    const userCompanyAccess = getUserCompanyAccessDelegate()
    const memberships = userCompanyAccess
      ? await userCompanyAccess.findMany({
          where: { userId: context.userId },
          select: { companyId: true },
        })
      : []
    const consultantCompanies = context.isPrimaryContact
      ? await prisma.company.findMany({
          where: { consultantId: context.consultantId },
          select: { id: true },
        })
      : []
    const idSet = new Set([
      ...consultantCompanies.map(c => c.id),
      ...membershipCompanyIds(memberships),
    ])
    return withoutInactiveCompanies(Array.from(idSet))
  }
  
  // Users have access to their own company only
  if (context.role === 'USER') {
    await ensureLegacyCompanyAccess(context.userId)
    const userCompanyAccess = getUserCompanyAccessDelegate()
    const memberships = userCompanyAccess
      ? await userCompanyAccess.findMany({
          where: { userId: context.userId },
          select: { companyId: true },
        })
      : []
    const ids = membershipCompanyIds(memberships)
    if (ids.length > 0) return withoutInactiveCompanies(ids)
    if (context.companyId) return withoutInactiveCompanies([context.companyId])
  }
  
  return []
}

/**
 * Build a Prisma where clause for company filtering based on user access
 */
export async function getCompanyAccessFilter(): Promise<{ id: { in: string[] } } | {}> {
  const context = await getUserContext()

  // Site admins see every company. Check this first so an empty personal
  // membership list cannot hide the whole tenant catalog.
  if (context?.role === 'SITEADMIN') {
    return {}
  }

  const companyIds = await getAccessibleCompanyIds()

  if (companyIds.length === 0) {
    return { id: { in: [] } }
  }

  return { id: { in: companyIds } }
}

