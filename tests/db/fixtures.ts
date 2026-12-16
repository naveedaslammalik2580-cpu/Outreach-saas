/**
 * Fixtures for the Phase 8B real-database suites.
 *
 * Built through the OWNER connection, because a fixture is setup rather than the
 * behaviour under test — the suites then exercise the restricted roles against
 * what these create. Every id is namespaced with the run id so cleanup is exact
 * and nothing can collide with seeded data.
 *
 * Every address uses `.invalid`, which RFC 6761 reserves and which can never be
 * registered, so no fixture can reach a real mailbox even if delivery were on.
 */
import type { PrismaClient } from '@prisma/client'

import { id, slug } from './helpers'

export interface Tenant {
  workspaceId: string
  adminId: string
  memberId: string
  otherMemberId: string
  brandAId: string
  brandBId: string
}

/** A hashed password placeholder. Never a real credential; no login uses it. */
const PLACEHOLDER_HASH = '$2a$10$p8bTestOnlyPlaceholderHashValueNotUsableXXXXXXXXXXXXXXXXX'

/**
 * A workspace with an admin, two members, and two brands.
 *
 * `suffix` distinguishes tenants within one run, so a test can build two and
 * assert that neither can see the other.
 */
export async function createTenant(owner: PrismaClient, suffix: string): Promise<Tenant> {
  const workspaceId = id(`ws_${suffix}`)
  const adminId = id(`admin_${suffix}`)
  const memberId = id(`member_${suffix}`)
  const otherMemberId = id(`other_${suffix}`)
  const brandAId = id(`brandA_${suffix}`)
  const brandBId = id(`brandB_${suffix}`)

  await owner.workspace.create({
    data: { id: workspaceId, name: `P8B ${suffix}`, slug: slug(`ws-${suffix}`) },
  })

  await owner.user.createMany({
    data: [
      {
        id: adminId,
        email: `${adminId}@example.invalid`.toLowerCase(),
        passwordHash: PLACEHOLDER_HASH,
        name: `Admin ${suffix}`,
        role: 'ADMIN',
        workspaceId,
      },
      {
        id: memberId,
        email: `${memberId}@example.invalid`.toLowerCase(),
        passwordHash: PLACEHOLDER_HASH,
        name: `Member ${suffix}`,
        role: 'USER',
        workspaceId,
      },
      {
        id: otherMemberId,
        email: `${otherMemberId}@example.invalid`.toLowerCase(),
        passwordHash: PLACEHOLDER_HASH,
        name: `Other ${suffix}`,
        role: 'USER',
        workspaceId,
      },
    ],
  })

  await owner.brand.createMany({
    data: [
      { id: brandAId, workspaceId, name: `Brand A ${suffix}`, slug: slug(`ba-${suffix}`) },
      { id: brandBId, workspaceId, name: `Brand B ${suffix}`, slug: slug(`bb-${suffix}`) },
    ],
  })

  // The admin sees both brands; the member only Brand A. That asymmetry is what
  // the brand-scoping assertions rely on.
  await owner.brandMembership.createMany({
    data: [
      { id: id(`bm_admin_a_${suffix}`), workspaceId, brandId: brandAId, userId: adminId },
      { id: id(`bm_admin_b_${suffix}`), workspaceId, brandId: brandBId, userId: adminId },
      { id: id(`bm_member_a_${suffix}`), workspaceId, brandId: brandAId, userId: memberId },
      { id: id(`bm_other_a_${suffix}`), workspaceId, brandId: brandAId, userId: otherMemberId },
    ],
  })

  return { workspaceId, adminId, memberId, otherMemberId, brandAId, brandBId }
}

export interface LeadSpec {
  label: string
  tenant: Tenant
  ownerId: string
  brandId: string
  email: string
}

/** A lead, with `normalizedEmail` set the way the application sets it. */
export async function createLead(owner: PrismaClient, spec: LeadSpec): Promise<string> {
  const leadId = id(`lead_${spec.label}`)
  await owner.lead.create({
    data: {
      id: leadId,
      firstName: 'Fixture',
      lastName: spec.label,
      email: spec.email,
      normalizedEmail: spec.email.trim().toLowerCase(),
      company: 'P8B Fixture Co',
      ownerId: spec.ownerId,
      workspaceId: spec.tenant.workspaceId,
      brandId: spec.brandId,
    },
  })
  return leadId
}

/** A sender account, required by quota reservation. */
export async function createSender(
  owner: PrismaClient,
  tenant: Tenant,
  label: string,
  userId: string,
  brandId: string,
): Promise<string> {
  const senderId = id(`sender_${label}`)
  await owner.senderAccount.create({
    data: {
      id: senderId,
      workspaceId: tenant.workspaceId,
      brandId,
      ownerId: userId,
      email: `${senderId}@example.invalid`.toLowerCase(),
      name: `Sender ${label}`,
      dailyLimit: 10,
    },
  })
  return senderId
}

/** The tables these fixtures touch, in child-before-parent order. */
export const FIXTURE_TABLES = [
  'SendWorkItem', 'EmailLog', 'LeadReply', 'Notification', 'ActivityLog',
  'CampaignLead', 'Campaign', 'OutreachBatch', 'LeadImportPreview', 'Lead',
  'EmailSuppression', 'SenderAccountDayUsage', 'CampaignDayUsage', 'SenderDayUsage', 'SenderAccount', 'EmailTemplate',
  'RefreshToken', 'BrandMembership', 'Brand', 'User', 'Workspace',
  'JobLock', 'WebhookLog',
] as const
