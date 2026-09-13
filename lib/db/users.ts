import { prisma } from './client'
import { DatabaseUnavailableError, isDatabaseUnavailable } from './availability'
import type { CreateUserInput, UpdateUserInput } from './types'

const USER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  workspaceId: true,
  emailVerified: true,
  // Needed by every credential-issuing path so a new token is stamped with the
  // generation current at the moment the caller was authenticated. Not a
  // secret — it is an opaque counter — so it is safe in the "safe" select.
  sessionVersion: true,
  createdAt: true,
  updatedAt: true,
} as const

export async function getUserById(id: string) {
  try {
    return await prisma.user.findUnique({
      where: { id },
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:getUserById]', error)
    return null
  }
}

// Only use for auth — never send to frontend
export async function getUserByEmail(email: string) {
  try {
    return await prisma.user.findUnique({
      where: { email },
    })
  } catch (error) {
    console.error('[users:getUserByEmail]', error)
    return null
  }
}

/**
 * The same lookup, but unavailability is raised instead of flattened to null.
 *
 * Authentication must be able to tell "no such user" from "the database refused
 * the query": the first is `401 Invalid credentials`, the second is a `503`. The
 * null-returning version above cannot express that difference, which is why the
 * login route used to report a database outage as a wrong password.
 *
 * `null` from this function means exactly one thing — there is no user with that
 * address.
 */
export async function findUserForAuthentication(email: string) {
  try {
    return await prisma.user.findUnique({ where: { email } })
  } catch (error) {
    if (isDatabaseUnavailable(error)) {
      // No detail is logged beyond the classification: the message can carry the
      // address that was looked up.
      console.error('[users:findUserForAuthentication] database unavailable')
      throw new DatabaseUnavailableError()
    }
    console.error('[users:findUserForAuthentication]', error)
    throw error
  }
}

export async function getAllUsers(workspaceId: string) {
  try {
    return await prisma.user.findMany({
      where: { workspaceId },
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:getAllUsers]', error)
    return null
  }
}

export async function createUser(data: CreateUserInput) {
  try {
    return await prisma.user.create({
      data,
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:createUser]', error)
    return null
  }
}

/** Existing direct member-creation flow, with access grants in the same commit. */
export async function createMemberWithBrands(data: CreateUserInput, brandIds: string[], adminId: string) {
  if (new Set(brandIds).size !== brandIds.length) throw new Error('Duplicate brand assignments')
  if (data.role !== 'ADMIN' && brandIds.length === 0) throw new Error('Select at least one active brand')
  return prisma.$transaction(async (tx) => {
    const admin = await tx.user.findFirst({ where: { id: adminId, workspaceId: data.workspaceId, role: 'ADMIN' } })
    if (!admin) throw new Error('Administrator access required')
    const brands = await tx.brand.count({ where: { id: { in: brandIds }, workspaceId: data.workspaceId, status: 'ACTIVE' } })
    if (brands !== brandIds.length) throw new Error('Select active brands in this workspace')
    const user = await tx.user.create({ data, select: USER_SAFE_SELECT })
    if (brandIds.length) await tx.brandMembership.createMany({
      data: brandIds.map((brandId) => ({ brandId, workspaceId: data.workspaceId, userId: user.id })),
    })
    return { ...user, brandIds }
  })
}

export async function updateUser(id: string, data: UpdateUserInput) {
  try {
    return await prisma.user.update({
      where: { id },
      data,
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:updateUser]', error)
    return null
  }
}

/**
 * Thrown when a member still carries history that a delete would destroy.
 *
 * Every one of those relations cascades in the database, so a plain delete is
 * silent data loss. Removing a member has to be preceded by reassigning their
 * leads and retiring their sender accounts; the send history itself is not
 * transferable, which is exactly why this refuses rather than warns.
 */
export class UserHasHistoryError extends Error {
  constructor(readonly counts: Record<string, number>) {
    super('This member still has outreach history. Reassign it before removing them.')
    this.name = 'UserHasHistoryError'
  }
}

export async function deleteUser(id: string) {
  try {
    const [emailLogs, leads, batches, activityLogs, workItems] = await Promise.all([
      prisma.emailLog.count({ where: { sentById: id } }),
      prisma.lead.count({ where: { ownerId: id } }),
      prisma.outreachBatch.count({ where: { ownerId: id } }),
      prisma.activityLog.count({ where: { userId: id } }),
      prisma.sendWorkItem.count({ where: { ownerId: id } }),
    ])
    const counts = { emailLogs, leads, batches, activityLogs, workItems }
    if (Object.values(counts).some((n) => n > 0)) {
      throw new UserHasHistoryError(counts)
    }
    return await prisma.user.delete({ where: { id } })
  } catch (error) {
    if (error instanceof UserHasHistoryError) throw error
    console.error('[users:deleteUser]', error)
    return null
  }
}
