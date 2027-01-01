import type { Actor } from '@/lib/server/authz'
import { withDailyUsage } from '@/lib/server/quota'
import { principalBrandAccessWithin } from '@/lib/server/brandAccess'
import { DatabaseUnavailableError, isDatabaseUnavailable } from './availability'
import { prisma } from './client'
import type { CreateSenderAccountInput, UpdateSenderAccountInput } from './types'
import { WarmupStatus, type Prisma } from '@prisma/client'

const SENDER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  warmupStatus: true,
  dailySent: true,
  dailyLimit: true,
  isActive: true,
  ownerId: true,
  workspaceId: true,
  brandId: true,
  signatureId: true,
  // Mailbox status only — the encrypted token is never selected.
  mailboxConnection: { select: { provider: true, status: true, email: true } },
  createdAt: true,
  updatedAt: true,
} as const

/**
 * Thrown when a sender is pointed at a signature that is not an active
 * signature of its own brand.
 *
 * The composite foreign key refuses the write independently, but a constraint
 * violation surfaces as an unexplained 500; this makes the refusal a 404 that
 * neither confirms nor denies that the id exists elsewhere.
 */
export class SenderSignatureError extends Error {
  constructor() {
    super('That signature is not an active signature of this sender’s brand.')
    this.name = 'SenderSignatureError'
  }
}

/** Runs inside the caller's transaction, so the signature cannot be deactivated between check and write. */
async function assertSignatureBelongsToBrand(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  brandId: string,
  signatureId: string,
) {
  const signature = await tx.emailSignature.findFirst({
    where: { id: signatureId, workspaceId, brandId, isActive: true },
    select: { id: true },
  })
  if (!signature) throw new SenderSignatureError()
}

export async function getSenderAccountById(id: string) {
  try {
    return await prisma.senderAccount.findUnique({
      where: { id },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountById]', error)
    return null
  }
}

/**
 * `brandIds` is the caller's *already-authorized* set, produced by
 * `listAccessibleBrandIds`. It is applied as `brandId: { in: … }`, so an empty
 * array matches nothing — which is the correct result for a member with no
 * brand assignments, and is why it is passed explicitly rather than defaulted.
 */
export async function getSenderAccountsPage(
  actor: Pick<Actor, 'workspaceId' | 'userId' | 'isAdmin'>,
  skip: number,
  take: number,
  brandIds: string[],
  team = false,
) {
  try {
    const { workspaceId } = actor
    const includeTeam = team && actor.isAdmin
    const where = {
      workspaceId,
      brandId: { in: brandIds },
      ...(includeTeam ? {} : { ownerId: actor.userId }),
    }
    const [items, total] = await Promise.all([
      prisma.senderAccount.findMany({
        where,
        skip,
        take,
        select: {
          ...SENDER_SAFE_SELECT,
          ...(includeTeam ? { owner: { select: { name: true } } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      prisma.senderAccount.count({ where }),
    ])
    return { items: await withDailyUsage(workspaceId, items), total }
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountsPage]', error)
    if (isDatabaseUnavailable(error)) throw new DatabaseUnavailableError()
    return null
  }
}

export async function createSenderAccount(data: CreateSenderAccountInput) {
  try {
    return await prisma.$transaction(async tx => {
      if (!await principalBrandAccessWithin(tx, data.ownerId, data.workspaceId, data.brandId)) return null
      if (data.signatureId) await assertSignatureBelongsToBrand(tx, data.workspaceId, data.brandId, data.signatureId)
      return tx.senderAccount.create({
      // A newly added identity starts switched off and cold, whoever added it.
      // The column defaults are `isActive: true` / `COLD`, so relying on them
      // would let a freshly typed address be picked up by the next send before
      // anyone had confirmed the domain is really ours. Enabling it is a
      // separate, deliberate action.
      data: { ...data, isActive: false, warmupStatus: WarmupStatus.COLD },
      select: SENDER_SAFE_SELECT,
    })
    })
  } catch (error) {
    if (error instanceof SenderSignatureError) throw error
    console.error('[senderAccounts:createSenderAccount]', error)
    return null
  }
}

export async function updateSenderAccount(id: string, data: UpdateSenderAccountInput) {
  try {
    // A plain update when no signature is involved, so the common edit keeps
    // its single statement. The brand is read only when it has to be: the
    // signature must belong to *this* account's brand, and the account is the
    // only thing that knows which brand that is.
    if (data.signatureId === undefined) {
      return await prisma.senderAccount.update({ where: { id }, data, select: SENDER_SAFE_SELECT })
    }
    return await prisma.$transaction(async tx => {
      const existing = await tx.senderAccount.findUnique({
        where: { id },
        select: { brandId: true, workspaceId: true },
      })
      if (!existing) return null
      if (data.signatureId) {
        await assertSignatureBelongsToBrand(tx, existing.workspaceId, existing.brandId, data.signatureId)
      }
      return tx.senderAccount.update({ where: { id }, data, select: SENDER_SAFE_SELECT })
    })
  } catch (error) {
    if (error instanceof SenderSignatureError) throw error
    console.error('[senderAccounts:updateSenderAccount]', error)
    return null
  }
}

export async function updateWarmupStatus(id: string, status: WarmupStatus) {
  try {
    return await prisma.senderAccount.update({
      where: { id },
      data: { warmupStatus: status },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:updateWarmupStatus]', error)
    return null
  }
}

export async function resetDailySentCounts(workspaceId: string) {
  try {
    return await prisma.senderAccount.updateMany({
      where: { workspaceId },
      data: { dailySent: 0 },
    })
  } catch (error) {
    console.error('[senderAccounts:resetDailySentCounts]', error)
    return null
  }
}

export async function deleteSenderAccount(id: string, workspaceId: string) {
  try {
    // A new grant may have arrived during revocation. Never cascade-delete it.
    return await prisma.senderAccount.deleteMany({
      where: {
        id, workspaceId,
        OR: [
          { mailboxConnection: null },
          { mailboxConnection: { is: { status: 'REVOKED', encryptedRefreshToken: '' } } },
        ],
      },
    })
  } catch (error) {
    console.error('[senderAccounts:deleteSenderAccount]', error)
    return null
  }
}
