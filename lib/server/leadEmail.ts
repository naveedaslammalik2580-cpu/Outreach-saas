/**
 * Lead address normalization and the per-user duplicate rule.
 *
 * A duplicate is `workspaceId + ownerId + normalizedEmail`. Two members of the
 * same workspace may each own the same address — they are separate
 * relationships with separate conversations — but one member may not own it
 * twice.
 *
 * Normalization is applied on create, import, address edit and reassignment, so
 * a difference in casing or surrounding whitespace can never produce a second
 * record that the rule would otherwise catch.
 *
 * This is deliberately separate from suppression: suppression is keyed by
 * address for the whole workspace and applies no matter who owns the lead.
 */
import { prisma } from '@/lib/db/client'
import type { Prisma } from '@prisma/client'

/** The canonical form used for every duplicate comparison. */
export function normalizeLeadEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * Syntax-only validation.
 *
 * Deliberately makes no claim that the mailbox exists — that needs MX/SMTP
 * checks which are not performed in this phase.
 */
const EMAIL_SYNTAX = /^[^\s@,;]+@[^\s@,;]+\.[a-z]{2,}$/i

export function isValidEmailSyntax(email: string): boolean {
  return email.length <= 254 && EMAIL_SYNTAX.test(email)
}

/**
 * Normalized addresses this owner already holds **in this brand**.
 *
 * The brand is part of the key, so the same address held by the same person
 * under a different brand is not a duplicate — it is a second, genuinely
 * separate business relationship.
 */
export async function ownerEmailSet(
  workspaceId: string,
  brandId: string,
  ownerId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<Set<string>> {
  const rows = await db.lead.findMany({
    where: { workspaceId, brandId, ownerId },
    select: { normalizedEmail: true },
  })
  return new Set(rows.map((r) => r.normalizedEmail))
}

/**
 * Addresses held by *other* members of the workspace.
 *
 * Used only to show an admin a non-blocking note. It returns addresses, never
 * lead records, so it cannot leak another member's lead details.
 */
export async function otherOwnersEmailSet(
  workspaceId: string,
  brandId: string,
  ownerId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<Set<string>> {
  const rows = await db.lead.findMany({
    where: { workspaceId, brandId, ownerId: { not: ownerId } },
    select: { normalizedEmail: true },
  })
  return new Set(rows.map((r) => r.normalizedEmail))
}

/** Whether this owner already holds the address in this brand. */
export async function ownerHasLead(
  workspaceId: string,
  brandId: string,
  ownerId: string,
  email: string,
): Promise<boolean> {
  const found = await prisma.lead.findFirst({
    where: { workspaceId, brandId, ownerId, normalizedEmail: normalizeLeadEmail(email) },
    select: { id: true },
  })
  return found !== null
}

export type ReassignResult =
  | { ok: true }
  | { ok: false; status: number; error: string }

/**
 * Moves a lead to a new owner, refusing a move that would duplicate.
 *
 * The check and the write happen in one transaction, so a concurrent import for
 * the destination user cannot slip a conflicting address in between — the
 * unique index is the final guard either way.
 *
 * Historical `EmailLog` attribution is deliberately untouched: past sends stay
 * credited to whoever actually made them.
 */
export async function reassignLeadOwner(input: {
  leadId: string
  workspaceId: string
  newOwnerId: string
}): Promise<ReassignResult> {
  try {
    await prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id: input.leadId, workspaceId: input.workspaceId },
        select: { id: true, ownerId: true, brandId: true, normalizedEmail: true },
      })
      if (!lead) throw new ReassignError(404, 'Lead not found')
      if (lead.ownerId === input.newOwnerId) return

      const owner = await tx.user.findFirst({
        where: { id: input.newOwnerId, workspaceId: input.workspaceId },
        select: { id: true, name: true },
      })
      if (!owner) throw new ReassignError(404, 'Member not found')

      // The new owner must also be able to work in the lead's brand, or a
      // reassignment would hand them a record they cannot legitimately see.
      const newOwner = await tx.user.findFirst({
        where: { id: input.newOwnerId, workspaceId: input.workspaceId },
        select: { role: true },
      })
      if (newOwner && newOwner.role !== 'ADMIN') {
        const access = await tx.brandMembership.findFirst({
          where: {
            userId: input.newOwnerId,
            brandId: lead.brandId,
            workspaceId: input.workspaceId,
          },
          select: { id: true },
        })
        if (!access) {
          throw new ReassignError(
            409,
            `${owner.name} is not assigned to this lead's brand. Assign them to it first.`,
          )
        }
      }

      const clash = await tx.lead.findFirst({
        where: {
          workspaceId: input.workspaceId,
          // Scoped to the brand, matching the unique index exactly.
          brandId: lead.brandId,
          ownerId: input.newOwnerId,
          normalizedEmail: lead.normalizedEmail,
        },
        select: { id: true },
      })
      if (clash) {
        throw new ReassignError(
          409,
          `${owner.name} already owns a lead with this email address. Resolve that conflict before reassigning.`,
        )
      }

      await tx.lead.update({ where: { id: lead.id }, data: { ownerId: input.newOwnerId } })
    })
    return { ok: true }
  } catch (error) {
    if (error instanceof ReassignError) {
      return { ok: false, status: error.status, error: error.message }
    }
    // A unique-constraint violation means a concurrent write won the race.
    return {
      ok: false,
      status: 409,
      error: 'That member already owns a lead with this email address.',
    }
  }
}

class ReassignError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ReassignError'
  }
}
