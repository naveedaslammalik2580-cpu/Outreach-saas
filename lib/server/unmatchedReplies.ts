/**
 * The review queue for inbound mail we could not attach to a conversation.
 *
 * ── Why scoping this is awkward ───────────────────────────────────────────
 *
 * `UnprocessedInboundEmail` has no `workspaceId`. That is not an oversight: a
 * row lands here precisely *because* nothing identified the conversation, and
 * inventing a tenant for it would be the same guessing the inbound resolver had
 * removed. So the queue cannot simply be filtered by the reader's workspace the
 * way every other collection is.
 *
 * What we can do is ask a narrower question — *does this sender exist as a lead,
 * and in whose workspace?* — and only then decide whether an admin may see it.
 * Two rules make that safe:
 *
 *   1. **Unambiguous only.** The address must resolve to exactly one workspace.
 *      This codebase deliberately allows the same address to be a lead in more
 *      than one workspace (`Lead` is unique on
 *      `[workspaceId, brandId, ownerId, normalizedEmail]`, and the fixtures
 *      contain duplicates). If two tenants both know the sender, showing the
 *      message to either would disclose a third party's correspondence to
 *      someone with no claim to it, so it is shown to neither.
 *
 *   2. **Never widen.** A row whose sender matches no lead anywhere stays
 *      invisible. The brief allowed for a system-level administrator to see
 *      those; this project has no such role — `Role` is `ADMIN | USER` and
 *      `ADMIN` is workspace-scoped — and inventing one to satisfy a screen would
 *      be a far larger change than the screen is worth. Those rows are still
 *      retained in the table and reachable by an operator with database access.
 *
 * The consequence worth stating plainly: this queue shows a **subset** of
 * unmatched mail, not all of it. That is the deliberate trade — under-exposing
 * is recoverable, cross-tenant disclosure is not.
 *
 * Everything here is read-only with respect to the message itself. Nothing in
 * this module attributes a reply, creates a `LeadReply`, touches a lead or
 * changes automation; the only write is the review flag.
 */
import { prisma } from '@/lib/db/client'
import { resolveWorkspacesForEmail, resolveWorkspacesForEmails } from '@/lib/email/suppression'
import type { Actor } from './authz'

export interface UnmatchedReplyRow {
  id: string
  provider: string
  fromEmail: string
  subject: string | null
  /** Plain text only. The stored HTML part is never returned to the browser. */
  bodyText: string | null
  reason: string
  receivedAt: Date
  reviewed: boolean
  reviewedAt: Date | null
  reviewedByName: string | null
}

export interface UnmatchedRepliesPage {
  items: UnmatchedReplyRow[]
  pagination: { page: number; limit: number; total: number; totalPages: number }
}

/** How many rows we will examine to fill one page. */
const SCAN_CEILING = 500

/**
 * Whether one message may be shown to this actor.
 *
 * Exported for the item route, so the list and the single-row update cannot
 * drift apart on who is allowed to see what.
 */
export async function isVisibleToActor(fromEmail: string, actor: Actor): Promise<boolean> {
  return visibleForWorkspaces(await resolveWorkspacesForEmail(fromEmail), actor)
}

/** The visibility rule itself, shared by the single and the batched lookup. */
function visibleForWorkspaces(workspaces: string[], actor: Actor): boolean {
  // Exactly one, and it must be the reader's own. Zero means nothing claims the
  // sender; more than one means two tenants both do, and neither may see it.
  return workspaces.length === 1 && workspaces[0] === actor.workspaceId
}

/**
 * One page of the messages this admin may review, newest first.
 *
 * Visibility is decided per row against the database rather than in a `where`
 * clause, because the deciding fact — which workspace owns a lead with this
 * sender's address — lives on a different table and cannot be expressed as a
 * filter on this one. Rows are therefore scanned newest-first and filtered, up
 * to `SCAN_CEILING`, which keeps a pathological backlog from turning one page
 * request into an unbounded walk.
 */
export async function listUnmatchedReplies(
  actor: Actor,
  options: { page?: number; limit?: number; includeReviewed?: boolean } = {},
): Promise<UnmatchedRepliesPage> {
  const page = Math.max(1, options.page ?? 1)
  const limit = Math.min(50, Math.max(1, options.limit ?? 20))

  const candidates = await prisma.unprocessedInboundEmail.findMany({
    where: options.includeReviewed ? {} : { reviewed: false },
    orderBy: { receivedAt: 'desc' },
    take: SCAN_CEILING,
    select: {
      id: true,
      provider: true,
      fromEmail: true,
      subject: true,
      bodyText: true,
      reason: true,
      receivedAt: true,
      reviewed: true,
      reviewedAt: true,
      reviewedBy: { select: { name: true } },
    },
  })

  // One query for every distinct sender on the page, applying exactly the rule
  // `isVisibleToActor` applies to a single address. This was a query per
  // distinct sender — up to 500 sequential lookups for one page.
  const workspacesByAddress = await resolveWorkspacesForEmails([...new Set(candidates.map((c) => c.fromEmail))])
  const byAddress = new Map<string, boolean>()
  for (const [address, workspaces] of workspacesByAddress) {
    byAddress.set(address, visibleForWorkspaces(workspaces, actor))
  }

  const visible = candidates.filter((c) => byAddress.get(c.fromEmail))
  const total = visible.length
  const start = (page - 1) * limit

  return {
    items: visible.slice(start, start + limit).map((row) => ({
      id: row.id,
      provider: row.provider,
      fromEmail: row.fromEmail,
      subject: row.subject,
      bodyText: row.bodyText,
      reason: row.reason,
      receivedAt: row.receivedAt,
      reviewed: row.reviewed,
      reviewedAt: row.reviewedAt,
      reviewedByName: row.reviewedBy?.name ?? null,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  }
}

/**
 * Marks every unreviewed message this admin may see as reviewed.
 *
 * Applies exactly the visibility rule the list uses, over the same newest-first
 * window (`SCAN_CEILING`), so it can never touch a row the admin could not see
 * in the queue — mail from an unknown sender, or from an address two workspaces
 * share, is left alone. Rows already reviewed keep their original reviewer.
 * A backlog larger than the window is cleared by running it again.
 */
export async function markAllUnmatchedReviewed(actor: Actor): Promise<{ count: number }> {
  const candidates = await prisma.unprocessedInboundEmail.findMany({
    where: { reviewed: false },
    orderBy: { receivedAt: 'desc' },
    take: SCAN_CEILING,
    select: { id: true, fromEmail: true },
  })
  if (candidates.length === 0) return { count: 0 }

  const workspacesByAddress = await resolveWorkspacesForEmails([...new Set(candidates.map((c) => c.fromEmail))])
  const ids = candidates
    .filter((c) => visibleForWorkspaces(workspacesByAddress.get(c.fromEmail) ?? [], actor))
    .map((c) => c.id)
  if (ids.length === 0) return { count: 0 }

  const result = await prisma.unprocessedInboundEmail.updateMany({
    // `reviewed: false` again, so a row reviewed a moment ago keeps its reviewer.
    where: { id: { in: ids }, reviewed: false },
    data: { reviewed: true, reviewedAt: new Date(), reviewedById: actor.userId },
  })
  return { count: result.count }
}

export type MarkResult = { ok: true } | { ok: false; status: number; error: string }

/**
 * Marks one message reviewed.
 *
 * Re-checks visibility against the row itself rather than trusting that the
 * caller only ever saw ids it was allowed to see — an id from a list is a
 * request, not a permission. A row this actor may not see reports **404**, the
 * same convention the rest of the application uses, so the response cannot be
 * used to discover that a message exists.
 */
export async function markUnmatchedReviewed(id: string, actor: Actor): Promise<MarkResult> {
  const row = await prisma.unprocessedInboundEmail.findUnique({
    where: { id },
    select: { id: true, fromEmail: true, reviewed: true },
  })
  if (!row) return { ok: false, status: 404, error: 'Message not found' }
  if (!(await isVisibleToActor(row.fromEmail, actor))) {
    return { ok: false, status: 404, error: 'Message not found' }
  }

  await prisma.unprocessedInboundEmail.update({
    where: { id: row.id },
    // Reviewing is recorded once. Re-marking an already-reviewed row keeps the
    // original reviewer and time rather than overwriting who actually dealt
    // with it.
    data: row.reviewed
      ? {}
      : { reviewed: true, reviewedAt: new Date(), reviewedById: actor.userId },
  })
  return { ok: true }
}
