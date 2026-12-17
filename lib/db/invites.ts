import crypto from 'crypto'
import { hashAuthToken } from '@/lib/auth/tokenHash'
import { prisma } from './client'
import type { Role } from './types'

/**
 * Team invitations.
 *
 * Replaces admin-set passwords: the admin invites an email address with a
 * role and brand assignment, the invitee proves control of that mailbox by
 * opening the emailed link, and sets their own name and password. The admin
 * never knows — and cannot choose — the member's password.
 *
 * Token rules, mirroring the lessons from email verification:
 * - 32 random bytes, only the SHA-256 hash is stored;
 * - the raw token leaves the server exactly once, inside the invite email —
 *   no API response ever carries it, so an admin session cannot be used to
 *   accept an invite as someone else;
 * - 7-day expiry, single use (acceptance is a conditional update out of the
 *   pending state), bound to the invited email and workspace;
 * - resending rotates the token, so an older forwarded link dies.
 */

export const INVITE_TTL_DAYS = 7

export type InviteErrorCode =
  | 'FORBIDDEN'
  | 'EMAIL_TAKEN'
  | 'INVALID_BRANDS'
  | 'BRANDS_REQUIRED'
  | 'DUPLICATE_BRANDS'
  | 'NOT_FOUND'
  | 'INVALID_TOKEN'
  | 'BRANDS_UNAVAILABLE'

export class InviteError extends Error {
  constructor(
    readonly code: InviteErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'InviteError'
  }
}

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function mintToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

function inviteExpiry(from = new Date()): Date {
  return new Date(from.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000)
}

const INVITE_SAFE_SELECT = {
  id: true,
  email: true,
  role: true,
  brandIds: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
} as const

export interface PendingInvite {
  id: string
  email: string
  role: Role
  brandIds: string[]
  expiresAt: Date
  createdAt: Date
  updatedAt: Date
}

/** The interactive-transaction client: same delegates, no $transaction etc. */
type InviteTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0]

async function assertAdmin(tx: InviteTx, adminId: string, workspaceId: string) {
  const admin = await tx.user.findFirst({
    where: { id: adminId, workspaceId, role: 'ADMIN' },
    select: { id: true, name: true },
  })
  if (!admin) throw new InviteError('FORBIDDEN', 'Administrator access required', 403)
  return admin
}

async function assertActiveBrands(tx: InviteTx, workspaceId: string, brandIds: string[]) {
  if (new Set(brandIds).size !== brandIds.length) {
    throw new InviteError('DUPLICATE_BRANDS', 'Duplicate brand assignments', 400)
  }
  if (!brandIds.length) return
  const count = await tx.brand.count({
    where: { id: { in: brandIds }, workspaceId, status: 'ACTIVE' },
  })
  if (count !== brandIds.length) {
    throw new InviteError('INVALID_BRANDS', 'Select active brands in this workspace', 400)
  }
}

/**
 * Creates a pending invite, or rotates the existing pending one for the same
 * address in this workspace (new token, new expiry, updated role/brands).
 *
 * Returns the raw token to the caller for the invite email ONLY. Callers must
 * never put it in an API response.
 */
export async function createOrRotateInvite(input: {
  adminId: string
  workspaceId: string
  email: string
  role: Role
  brandIds: string[]
}): Promise<{ invite: PendingInvite; token: string; resent: boolean }> {
  const email = normalizeInviteEmail(input.email)
  if (input.role !== 'ADMIN' && input.brandIds.length === 0) {
    throw new InviteError('BRANDS_REQUIRED', 'Select at least one active brand', 400)
  }
  const token = mintToken()
  const tokenHash = hashInviteToken(token)
  const expiresAt = inviteExpiry()

  const result = await prisma.$transaction(async (tx) => {
    await assertAdmin(tx, input.adminId, input.workspaceId)
    await assertActiveBrands(tx, input.workspaceId, input.brandIds)

    // Email is globally unique: an address that already has an account —
    // in any workspace — cannot be invited. Inviting it anyway and letting
    // acceptance sort it out would either take over that account or strand
    // the invitee; a clear refusal at invite time is the honest answer.
    const existingUser = await tx.user.findUnique({ where: { email }, select: { id: true } })
    if (existingUser) {
      throw new InviteError(
        'EMAIL_TAKEN',
        'A user with that email already exists. They cannot be invited to another workspace.',
        409,
      )
    }

    const pending = await tx.workspaceInvite.findFirst({
      where: {
        workspaceId: input.workspaceId,
        email,
        acceptedAt: null,
        revokedAt: null,
      },
      select: { id: true },
    })

    if (pending) {
      const invite = await tx.workspaceInvite.update({
        where: { id: pending.id },
        data: {
          role: input.role,
          brandIds: input.brandIds,
          tokenHash,
          invitedById: input.adminId,
          expiresAt,
        },
        select: INVITE_SAFE_SELECT,
      })
      return { invite, resent: true }
    }

    const invite = await tx.workspaceInvite.create({
      data: {
        workspaceId: input.workspaceId,
        email,
        role: input.role,
        brandIds: input.brandIds,
        tokenHash,
        invitedById: input.adminId,
        expiresAt,
      },
      select: INVITE_SAFE_SELECT,
    })
    return { invite, resent: false }
  })

  return { ...result, token }
}

/** Pending invites for the admin Team tab. Expired ones are shown as expired
 *  by the client from `expiresAt`; they stay listed until resent or revoked. */
export async function listPendingInvites(workspaceId: string): Promise<PendingInvite[]> {
  return prisma.workspaceInvite.findMany({
    where: { workspaceId, acceptedAt: null, revokedAt: null },
    select: INVITE_SAFE_SELECT,
    orderBy: { createdAt: 'desc' },
  })
}

/** Rotates the token and expiry of a pending invite. Returns the raw token
 *  for the email only, exactly like creation. */
export async function resendInvite(input: {
  adminId: string
  workspaceId: string
  inviteId: string
}): Promise<{ invite: PendingInvite; token: string }> {
  const token = mintToken()
  const invite = await prisma.$transaction(async (tx) => {
    await assertAdmin(tx, input.adminId, input.workspaceId)
    const rotated = await tx.workspaceInvite.updateMany({
      where: {
        id: input.inviteId,
        workspaceId: input.workspaceId,
        acceptedAt: null,
        revokedAt: null,
      },
      data: { tokenHash: hashInviteToken(token), expiresAt: inviteExpiry(), invitedById: input.adminId },
    })
    if (rotated.count !== 1) throw new InviteError('NOT_FOUND', 'Invite not found', 404)
    const invite = await tx.workspaceInvite.findUnique({
      where: { id: input.inviteId },
      select: INVITE_SAFE_SELECT,
    })
    if (!invite) throw new InviteError('NOT_FOUND', 'Invite not found', 404)
    return invite
  })
  return { invite, token }
}

/** Revokes a pending invite. The emailed link stops working immediately. */
export async function revokeInvite(input: {
  adminId: string
  workspaceId: string
  inviteId: string
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await assertAdmin(tx, input.adminId, input.workspaceId)
    const revoked = await tx.workspaceInvite.updateMany({
      where: {
        id: input.inviteId,
        workspaceId: input.workspaceId,
        acceptedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    })
    if (revoked.count !== 1) throw new InviteError('NOT_FOUND', 'Invite not found', 404)
  })
}

export interface InvitePreview {
  email: string
  role: Role
  workspaceName: string
  expiresAt: Date
}

/**
 * What the accept page may show before the invitee commits: which address
 * was invited, to which workspace, as what. Unknown, expired, revoked and
 * already-accepted tokens all answer the same null — the page must not
 * become an oracle for which tokens exist.
 */
export async function previewInvite(token: string): Promise<InvitePreview | null> {
  if (!token) return null
  const invite = await prisma.workspaceInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: {
      email: true,
      role: true,
      workspaceId: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
    },
  })
  if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
    return null
  }
  const workspace = await prisma.workspace.findUnique({
    where: { id: invite.workspaceId },
    select: { name: true },
  })
  if (!workspace) return null
  return {
    email: invite.email,
    role: invite.role,
    workspaceName: workspace.name,
    expiresAt: invite.expiresAt,
  }
}

export interface AcceptedInvite {
  user: {
    id: string
    name: string
    email: string
    role: Role
    workspaceId: string
    emailVerified: boolean
    sessionVersion: number
  }
  workspaceName: string
}

/**
 * Accepts an invite: creates the account with the invitee's own name and
 * password hash, grants the invited brands, and consumes the token — one
 * transaction, so a failure anywhere leaves the invite still usable and no
 * half-created account behind.
 *
 * The refresh token is minted by the caller (it must carry the new user's id)
 * and persisted here, inside the transaction, like registration does: either
 * the invitee gets a usable session or no account at all.
 *
 * Email is marked verified: opening the emailed link proves control of the
 * mailbox, which is all verification ever proved.
 */
export async function acceptInvite(input: {
  token: string
  name: string
  passwordHash: string
  userId: string
  refreshToken: string
  refreshTokenExpiry: Date
}): Promise<AcceptedInvite> {
  const tokenHash = hashInviteToken(input.token)
  const now = new Date()

  return prisma.$transaction(async (tx) => {
    const invite = await tx.workspaceInvite.findUnique({ where: { tokenHash } })
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= now) {
      throw new InviteError('INVALID_TOKEN', 'This invite link is invalid or has expired', 400)
    }

    // Someone registered the invited address after the invite was sent.
    // Refuse without consuming the token or touching that account.
    const existingUser = await tx.user.findUnique({
      where: { email: invite.email },
      select: { id: true },
    })
    if (existingUser) {
      throw new InviteError(
        'EMAIL_TAKEN',
        'An account with this email already exists. Sign in instead, or ask the admin for help.',
        409,
      )
    }

    // Brands are re-validated at acceptance: one archived or removed since
    // the invite is dropped, never granted. A member left with no brand at
    // all cannot work, so that refusal keeps the invite alive for the admin
    // to fix the assignment and resend.
    let brandIds: string[] = []
    if (invite.brandIds.length) {
      const active = await tx.brand.findMany({
        where: { id: { in: invite.brandIds }, workspaceId: invite.workspaceId, status: 'ACTIVE' },
        select: { id: true },
      })
      brandIds = active.map((b: { id: string }) => b.id)
    }
    if (invite.role !== 'ADMIN' && brandIds.length === 0) {
      throw new InviteError(
        'BRANDS_UNAVAILABLE',
        'The brands on this invite are no longer available. Ask the admin to send a new invite.',
        409,
      )
    }

    // Claim the token conditionally: two concurrent submissions of the same
    // link cannot both create an account, because only the first update
    // matches the still-pending row.
    const claimed = await tx.workspaceInvite.updateMany({
      where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { acceptedAt: now },
    })
    if (claimed.count !== 1) {
      throw new InviteError('INVALID_TOKEN', 'This invite link is invalid or has expired', 400)
    }

    const user = await tx.user.create({
      data: {
        id: input.userId,
        name: input.name,
        email: invite.email,
        passwordHash: input.passwordHash,
        role: invite.role,
        workspaceId: invite.workspaceId,
        emailVerified: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        workspaceId: true,
        emailVerified: true,
        sessionVersion: true,
      },
    })

    if (brandIds.length) {
      await tx.brandMembership.createMany({
        data: brandIds.map((brandId) => ({
          brandId,
          workspaceId: invite.workspaceId,
          userId: user.id,
        })),
      })
    }

    await tx.refreshToken.create({
      data: {
        token: hashAuthToken(input.refreshToken),
        userId: user.id,
        expiresAt: input.refreshTokenExpiry,
        // First token of a new family (reuse detection, refresh route).
        familyId: crypto.randomUUID(),
        generation: 0,
      },
    })

    // Any other pending invite for this address (another workspace, or a
    // duplicate row) is dead now that the account exists.
    await tx.workspaceInvite.updateMany({
      where: { email: invite.email, acceptedAt: null, revokedAt: null, id: { not: invite.id } },
      data: { revokedAt: now },
    })

    await tx.activityLog.create({
      data: {
        action: 'MEMBER_ADDED',
        description: `${user.name} joined via invite`,
        userId: user.id,
        workspaceId: invite.workspaceId,
      },
    })

    const workspace = await tx.workspace.findUnique({
      where: { id: invite.workspaceId },
      select: { name: true },
    })

    return { user, workspaceName: workspace?.name ?? '' }
  })
}
