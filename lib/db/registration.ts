import crypto from 'crypto'
import { Prisma, Role, BrandStatus } from '@prisma/client'
import { hashAuthToken } from '@/lib/auth/tokenHash'

import { prisma } from './client'
import { DATABASE_OPERATIONS_DISABLED_MESSAGE } from '@/lib/safety/controls'

/**
 * Creating a workspace and its first owner, atomically.
 *
 * Why this module exists
 * ---------------------
 * Registration used to be a sequence of independent calls — `createWorkspace`,
 * then `createUser`, then a refresh-token insert, then an update to stamp the
 * verification token. Each of those helpers wrapped everything in
 * `try { … } catch { return null }`, and the route turned a `null` workspace into
 * `500 {"error":"Failed to create workspace"}`.
 *
 * That had two consequences, both observed live:
 *
 *  1. **Every distinct failure looked identical.** A duplicate workspace name, a
 *     duplicate email and the Phase 0 capability guard refusing all database
 *     access all produced the same generic workspace error. The guard case is the
 *     one that actually happened: with `DATABASE_OPERATIONS_ENABLED` unset, the
 *     first query throws "Database operations are disabled by the server safety
 *     control", `createWorkspace` swallowed it, and the browser was told workspace
 *     creation had failed. Nothing pointed at the real cause.
 *  2. **A failure part-way through left an orphan.** The workspace was committed
 *     before the user was attempted, so a failure at the user, brand or token step
 *     left a workspace — and possibly a user — behind with no way to finish
 *     signing up and no way to retry the same name.
 *
 * Both are fixed by doing the whole thing in one transaction and returning a
 * *typed* outcome instead of `null`, so the caller can answer accurately without
 * ever seeing a Prisma or Postgres error.
 *
 * What a registration must create
 * -------------------------------
 * Workspace, ADMIN user, one ACTIVE brand, and the ADMIN's membership of that
 * brand. The brand is not optional: every list endpoint scopes by
 * `listAccessibleBrandIds`, which for a workspace with no brands returns an empty
 * set, so leads, campaigns, templates and metrics would all silently read as empty
 * and no brand-scoped work could be created. The onboarding checklist has no
 * "create a brand" step either, so nothing would prompt the new owner to fix it.
 *
 * The refresh token is created in the same transaction, so a signed-up owner
 * always has a usable session or no account at all.
 */

/** Why a registration could not be completed. Never contains a driver message. */
export type RegistrationFailure =
  /** The email is already registered. */
  | 'EMAIL_TAKEN'
  /** Another workspace already uses the slug this name produces. */
  | 'WORKSPACE_NAME_TAKEN'
  /** The workspace name cannot produce a usable slug. */
  | 'WORKSPACE_NAME_INVALID'
  /** The database is deliberately unavailable — a capability flag is off. */
  | 'UNAVAILABLE'
  /** Anything else. Logged server-side, reported generically. */
  | 'ERROR'

export interface RegisteredOwner {
  userId: string
  email: string
  name: string
  role: Role
  workspaceId: string
  workspaceName: string
  brandId: string
  /** The generation the caller must stamp on the credentials it issues. */
  sessionVersion: number
  /** Raw verification token. The caller builds the link; this is never logged. */
  verifyToken: string
}

export type RegistrationResult =
  | { ok: true; owner: RegisteredOwner }
  | { ok: false; reason: RegistrationFailure }

/**
 * A slug that satisfies the database's own rules.
 *
 * `Brand_slug_normalized` constrains brand slugs to `^[a-z0-9]+(-[a-z0-9]+)*$`,
 * so punctuation has to be removed rather than lowercased — the previous
 * `name.toLowerCase().replace(/\s+/g, '-')` turned "Acme, Inc." into
 * "acme,-inc.", which that constraint rejects outright. Workspace slugs are only
 * required to be non-empty, but using one rule for both keeps them consistent and
 * predictable.
 *
 * Returns null when nothing usable survives, so the caller can answer
 * "that name will not work" instead of hitting a constraint.
 */
export function toSlug(value: string): string | null {
  const slug = value
    .normalize('NFKD')
    // Drop combining marks so "Über" becomes "uber" rather than losing the U.
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')

  return slug.length > 0 ? slug : null
}

/** True when a thrown value is the Phase 0 capability guard, not a real fault. */
function isCapabilityGuard(error: unknown): boolean {
  return (
    error instanceof Error && error.message === DATABASE_OPERATIONS_DISABLED_MESSAGE
  )
}

/**
 * Maps a thrown value onto a reportable reason.
 *
 * Unique-violation targets are inspected so a duplicate email and a duplicate
 * workspace name can be told apart; Prisma reports both as `P2002`.
 *
 * Exported because this mapping *is* the fix. The live failure was a capability
 * guard being reported as a workspace error, and the only way to pin that is to
 * assert the classification directly — the unit harness replaces the real client,
 * so the guard cannot be made to fire through it.
 */
export function classifyRegistrationError(error: unknown): RegistrationFailure {
  if (isCapabilityGuard(error)) return 'UNAVAILABLE'

  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = error.meta?.['target']
    const fields = Array.isArray(target) ? target.map(String) : [String(target ?? '')]
    const joined = fields.join(',').toLowerCase()
    if (joined.includes('email')) return 'EMAIL_TAKEN'
    if (joined.includes('slug')) return 'WORKSPACE_NAME_TAKEN'
    // Prisma does not always populate `target` (it is absent on some pooled
    // connections). The only unique keys this transaction can violate are the
    // user's email and the workspace's slug, and the email is checked before the
    // transaction opens — so an unattributed conflict is the slug.
    return 'WORKSPACE_NAME_TAKEN'
  }

  if (error instanceof Prisma.PrismaClientInitializationError) return 'UNAVAILABLE'

  return 'ERROR'
}

export interface RegisterWorkspaceOwnerInput {
  /**
   * The id the user row will be created with.
   *
   * Supplied by the caller rather than defaulted, so the refresh token can be
   * signed with the real subject *before* the transaction opens and still be
   * persisted inside it. Without this the token would have to be signed against a
   * placeholder, or stored in a second commit that a failure could orphan.
   */
  userId: string
  name: string
  email: string
  /** Already hashed by the caller: this module never sees a plaintext password. */
  passwordHash: string
  workspaceName: string
  /** Opaque token the caller will email. Stored as given. */
  verifyToken: string
  verifyTokenExpiry: Date
  /** Signed refresh token to persist for the new session. */
  refreshToken: string
  refreshTokenExpiry: Date
  /** Name for the workspace's first brand. Defaults to the workspace name. */
  brandName?: string
}

/**
 * Creates a workspace, its ADMIN owner, the first brand, the owner's membership
 * of that brand, and the owner's refresh token — all or nothing.
 *
 * The email is checked first so the common duplicate-signup case answers without
 * opening a transaction, but the unique index remains the authority: two
 * simultaneous registrations of the same address are still separated by the
 * database, and the loser is reported as `EMAIL_TAKEN` rather than as an error.
 */
export async function registerWorkspaceOwner(
  input: RegisterWorkspaceOwnerInput,
): Promise<RegistrationResult> {
  const workspaceSlug = toSlug(input.workspaceName)
  if (!workspaceSlug) return { ok: false, reason: 'WORKSPACE_NAME_INVALID' }

  const brandName = input.brandName?.trim() || input.workspaceName.trim()
  const brandSlug = toSlug(brandName) ?? workspaceSlug

  const normalizedEmail = input.email.trim().toLowerCase()

  try {
    const owner = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      })
      if (existing) throw new DuplicateEmail()

      const workspace = await tx.workspace.create({
        data: { name: input.workspaceName.trim(), slug: workspaceSlug },
        select: { id: true, name: true },
      })

      const user = await tx.user.create({
        data: {
          id: input.userId,
          email: normalizedEmail,
          name: input.name.trim(),
          passwordHash: input.passwordHash,
          role: Role.ADMIN,
          workspaceId: workspace.id,
          verifyToken: input.verifyToken,
          verifyTokenExpiry: input.verifyTokenExpiry,
        },
        select: { id: true, email: true, name: true, role: true, sessionVersion: true },
      })

      // The caller signed its credentials against generation 0, which is the
      // column default. If that default ever changes, the tokens would be stamped
      // with a generation the row does not have and every request would 401 — so
      // fail the registration instead of issuing a credential that cannot work.
      if (user.sessionVersion !== 0) throw new UnexpectedSessionVersion(user.sessionVersion)

      const brand = await tx.brand.create({
        data: {
          workspaceId: workspace.id,
          name: brandName,
          slug: brandSlug,
          status: BrandStatus.ACTIVE,
        },
        select: { id: true },
      })

      // The owner is an ADMIN and therefore already has workspace-wide access,
      // but the membership row is still written: it is what the brand selector
      // and every membership-driven view read, and leaving it out would make the
      // owner invisible in their own brand's member list.
      await tx.brandMembership.create({
        data: { workspaceId: workspace.id, brandId: brand.id, userId: user.id },
      })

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

      return {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        brandId: brand.id,
        sessionVersion: user.sessionVersion,
        verifyToken: input.verifyToken,
      }
    })

    return { ok: true, owner }
  } catch (error) {
    if (error instanceof DuplicateEmail) return { ok: false, reason: 'EMAIL_TAKEN' }

    const reason = classifyRegistrationError(error)
    // Logged server-side only, and only the classification plus the driver's own
    // code — never the message, which can carry column values.
    const code =
      error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'n/a'
    console.error(`[registration] failed reason=${reason} prismaCode=${code}`)
    return { ok: false, reason }
  }
}

/** Signals a duplicate email from inside the transaction without a driver error. */
class DuplicateEmail extends Error {
  constructor() {
    super('email already registered')
    this.name = 'DuplicateEmail'
  }
}

/** A new user row did not start at session generation 0. */
class UnexpectedSessionVersion extends Error {
  constructor(actual: number) {
    super(`new user started at session generation ${actual}, expected 0`)
    this.name = 'UnexpectedSessionVersion'
  }
}
