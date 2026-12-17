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
    const blockers = Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${k}: ${n}`)
      .join(', ')
    super(`This member still has outreach history (${blockers}). Reassign it before removing them.`)
    this.name = 'UserHasHistoryError'
  }
}

/**
 * #57: every history-bearing relation to User (schema inventory), counted
 * and deleted in one serializable transaction so history created between
 * check and delete cannot be cascade-erased. Non-history rows that may
 * cascade safely: brand memberships, notifications, refresh tokens;
 * reviewedBy/recordedBy/owner/actingUser are SetNull where noted — owned
 * and acted email logs are still counted because attribution would be lost.
 */
type DeleteTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]

export async function deleteUser(id: string) {
  try {
    return await prisma.$transaction(async (tx: DeleteTx) => {
      const countQueries = [
        ['emailLogs', tx.emailLog.count({ where: { OR: [{ sentById: id }, { ownerId: id }, { actingUserId: id }] } })],
        ['leads', tx.lead.count({ where: { ownerId: id } })],
        ['campaigns', tx.campaign.count({ where: { ownerId: id } })],
        ['templates', tx.emailTemplate.count({ where: { ownerId: id } })],
        ['senderAccounts', tx.senderAccount.count({ where: { ownerId: id } })],
        ['mailboxConnections', tx.mailboxConnection.count({ where: { ownerId: id } })],
        ['followUps', tx.followUp.count({ where: { userId: id } })],
        ['batches', tx.outreachBatch.count({ where: { OR: [{ ownerId: id }, { createdById: id }] } })],
        ['approvals', tx.batchApproval.count({ where: { approvedById: id } })],
        ['activityLogs', tx.activityLog.count({ where: { userId: id } })],
        ['workItems', tx.sendWorkItem.count({ where: { ownerId: id } })],
        ['recordedReplies', tx.leadReply.count({ where: { recordedByUserId: id } })],
        ['senderDayUsage', tx.senderDayUsage.count({ where: { userId: id } })],
        ['importPreviews', tx.leadImportPreview.count({ where: { createdById: id } })],
        ['sentInvites', tx.workspaceInvite.count({ where: { invitedById: id } })],
      ] as const
      // Promise.all over [key, query] tuples would leave the inner count
      // queries unawaited; resolve each count before building the record.
      const entries = await Promise.all(
        countQueries.map(async ([key, query]) => [key, await query] as const),
      )
      const counts: Record<string, number> = Object.fromEntries(entries)
      if (Object.values(counts).some((n) => n > 0)) {
        throw new UserHasHistoryError(counts)
      }
      return tx.user.delete({ where: { id } })
    }, { isolationLevel: 'Serializable' })
  } catch (error) {
    if (error instanceof UserHasHistoryError) throw error
    console.error('[users:deleteUser]', error)
    return null
  }
}
