/**
 * The Activity page feed.
 *
 * The page used to read `ActivityLog` alone, and nothing in the email pipeline
 * writes to that table — sends, replies, opens and bounces never create a row —
 * so the feed held a handful of brand and member events and was empty for most
 * users. The facts it should show are already recorded where they happen:
 *
 *   - `EmailLog`        a send attempt (sent, failed, unconfirmed), and its
 *                       `openedAt` / `bouncedAt` status changes
 *   - `LeadReply`       a reply received or recorded
 *   - `ActivityLog`     workspace and admin events (members, brands, batches)
 *
 * So the feed is assembled from those, rather than depending on every code path
 * remembering to write a duplicate log row.
 *
 * Visibility is the same as the rest of the application:
 *   - brand scope from `scopedBrandIds` (the selected brand, or all accessible);
 *   - an admin sees the whole workspace;
 *   - a member sees mail for leads they own (the `/api/emails` rule), replies to
 *     their leads, and events they performed.
 *
 * Every source is capped at `limit` and fetched in parallel; the merge keeps the
 * newest `limit`. That is exact: the newest N overall are among the newest N of
 * each source.
 */
import { EmailSource, SendOutcome, type Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import type { Actor } from './authz'

export type ActivityKind =
  | 'email_sent'
  | 'email_failed'
  | 'email_uncertain'
  | 'email_opened'
  | 'email_bounced'
  | 'reply_received'
  | 'event'

export interface ActivityFeedEntry {
  /** Unique across sources: `<kind>:<source row id>`. */
  id: string
  kind: ActivityKind
  /** Short label, e.g. "Email sent". */
  action: string
  description: string
  createdAt: string
  user?: { name: string }
  brand?: { id: string; name: string } | null
  href?: string
}

const leadName = (lead: { firstName: string; lastName: string } | null | undefined) =>
  lead ? `${lead.firstName} ${lead.lastName}`.trim() || 'a lead' : 'a lead'

/** "BATCH_APPROVED" / "lead_replied" → "Batch approved" / "Lead replied". */
function humanise(action: string): string {
  const words = action.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Activity'
}

export async function activityFeed(
  actor: Actor,
  brandIds: string[],
  options: { limit?: number; includeWorkspaceEvents?: boolean } = {},
): Promise<ActivityFeedEntry[]> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50))
  const includeWorkspaceEvents = options.includeWorkspaceEvents ?? true

  const emailScope: Prisma.EmailLogWhereInput = {
    workspaceId: actor.workspaceId,
    brandId: { in: brandIds },
    // Account mail (verification, password reset) is not outreach activity.
    source: { not: EmailSource.TRANSACTIONAL },
    ...(actor.isAdmin ? {} : { OR: [{ ownerId: actor.userId }, { ownerId: null, sentById: actor.userId }] }),
  }
  const emailSelect = {
    id: true,
    subject: true,
    outcome: true,
    createdAt: true,
    openedAt: true,
    bouncedAt: true,
    leadId: true,
    lead: { select: { firstName: true, lastName: true } },
    sentBy: { select: { name: true } },
    brand: { select: { id: true, name: true } },
  } as const

  const [sends, opens, bounces, replies, events] = await Promise.all([
    prisma.emailLog.findMany({ where: emailScope, select: emailSelect, orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.emailLog.findMany({
      where: { ...emailScope, openedAt: { not: null } }, select: emailSelect, orderBy: { openedAt: 'desc' }, take: limit,
    }),
    prisma.emailLog.findMany({
      where: { ...emailScope, bouncedAt: { not: null } }, select: emailSelect, orderBy: { bouncedAt: 'desc' }, take: limit,
    }),
    prisma.leadReply.findMany({
      where: {
        workspaceId: actor.workspaceId,
        brandId: { in: brandIds },
        ...(actor.isAdmin ? {} : { lead: { ownerId: actor.userId } }),
      },
      select: {
        id: true,
        subject: true,
        source: true,
        receivedAt: true,
        leadId: true,
        lead: { select: { firstName: true, lastName: true } },
        recordedBy: { select: { name: true } },
        brand: { select: { id: true, name: true } },
      },
      orderBy: { receivedAt: 'desc' },
      take: limit,
    }),
    prisma.activityLog.findMany({
      where: actor.isAdmin
        ? {
            workspaceId: actor.workspaceId,
            OR: [...(includeWorkspaceEvents ? [{ brandId: null }] : []), { brandId: { in: brandIds } }],
          }
        : { workspaceId: actor.workspaceId, userId: actor.userId, brandId: { in: brandIds } },
      select: {
        id: true,
        action: true,
        description: true,
        createdAt: true,
        leadId: true,
        user: { select: { name: true } },
        brand: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    }),
  ])

  const entries: ActivityFeedEntry[] = []

  for (const e of sends) {
    const kind: ActivityKind =
      e.outcome === SendOutcome.FAILED ? 'email_failed'
        : e.outcome === SendOutcome.UNCERTAIN ? 'email_uncertain'
          : 'email_sent'
    const action = kind === 'email_failed' ? 'Email failed' : kind === 'email_uncertain' ? 'Send unconfirmed' : 'Email sent'
    entries.push({
      id: `${kind}:${e.id}`, kind, action,
      description: `${kind === 'email_failed' ? 'Could not send' : 'Sent'} “${e.subject}” to ${leadName(e.lead)}`,
      createdAt: e.createdAt.toISOString(),
      user: e.sentBy ? { name: e.sentBy.name } : undefined,
      brand: e.brand, href: `/leads/${e.leadId}`,
    })
  }
  for (const e of opens) {
    entries.push({
      id: `email_opened:${e.id}`, kind: 'email_opened', action: 'Email opened',
      description: `${leadName(e.lead)} opened “${e.subject}”`,
      createdAt: e.openedAt!.toISOString(), brand: e.brand, href: `/leads/${e.leadId}`,
    })
  }
  for (const e of bounces) {
    entries.push({
      id: `email_bounced:${e.id}`, kind: 'email_bounced', action: 'Email bounced',
      description: `“${e.subject}” to ${leadName(e.lead)} bounced`,
      createdAt: e.bouncedAt!.toISOString(), brand: e.brand, href: `/leads/${e.leadId}`,
    })
  }
  for (const r of replies) {
    entries.push({
      id: `reply_received:${r.id}`, kind: 'reply_received',
      action: r.source === 'MANUAL' ? 'Reply recorded' : 'Reply received',
      description: `${leadName(r.lead)} replied${r.subject ? `: “${r.subject}”` : ''}`,
      createdAt: r.receivedAt.toISOString(),
      user: r.recordedBy ? { name: r.recordedBy.name } : undefined,
      brand: r.brand, href: `/leads/${r.leadId}`,
    })
  }
  for (const a of events) {
    entries.push({
      id: `event:${a.id}`, kind: 'event', action: humanise(a.action), description: a.description,
      createdAt: a.createdAt.toISOString(),
      user: a.user ? { name: a.user.name } : undefined,
      brand: a.brand, href: a.leadId ? `/leads/${a.leadId}` : undefined,
    })
  }

  return entries
    .sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0))
    .slice(0, limit)
}
