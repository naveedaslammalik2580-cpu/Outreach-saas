/**
 * Development seed.
 *
 * Creates a fictional two-tenant fixture that exercises the parts of the schema
 * that are easy to get wrong: the per-owner lead rule, sender assignment and
 * defaults, approval snapshots, historical attribution, replies from two
 * different sources, and a send whose outcome was never resolved.
 *
 * Three rules this file keeps:
 *
 *  1. **Nothing here is dispatchable.** Every `SendWorkItem` is in a terminal
 *     state, both batches are COMPLETED or PAUSED_BY_USER, neither campaign is
 *     ACTIVE, and the one follow-up is scheduled in the future. Running a
 *     worker against a seeded database sends no email, because there is nothing
 *     for it to claim.
 *  2. **Every address is fictional.** `.example` and `.invalid` are reserved by
 *     RFC 2606 and RFC 6761 and can never be registered, so a seeded database
 *     cannot mail a real person even if delivery were switched on.
 *  3. **It refuses to run unless two separate opt-ins are set.** See below.
 *
 * Passwords are the well-known development strings printed at the end. They are
 * fine for a local database and are not fit for anything reachable.
 */
import {
  PrismaClient,
  BatchState,
  CampaignStatus,
  EmailSource,
  EmailStatus,
  LeadQualification,
  Plan,
  RecipientStepState,
  ReplySource,
  Role,
  SendOutcome,
  Stage,
  WarmupStatus,
  WorkItemState,
} from '@prisma/client'
import bcrypt from 'bcryptjs'

// Mutating operation: require both database access and a seed-specific opt-in.
// Fail closed — anything other than the exact lowercase string "true" is off.
if (
  process.env.ALLOW_DATABASE_SEED !== 'true' ||
  process.env.DATABASE_OPERATIONS_ENABLED !== 'true'
) {
  console.error('[safety] Database seeding is disabled')
  process.exit(1)
}

/**
 * The seed runs on its own connection, chosen explicitly.
 *
 * It writes fixtures across every table, so it needs more than the restricted
 * runtime role has: `outreach_app` cannot be assumed to satisfy every write
 * here, and pointing the seed at the runtime credential by accident is exactly
 * the mistake worth preventing.
 *
 * Order of preference, first one set wins:
 *
 *   SEED_DATABASE_URL       an explicit, privileged seed connection
 *   MIGRATION_DATABASE_URL  the schema owner, already used for DDL
 *   DIRECT_URL              Prisma's session-mode migration connection
 *   (Prisma default)        whatever the datasource resolves, i.e. DATABASE_URL
 *
 * Only the *name* of the chosen variable is ever logged — never its value.
 */
function resolveSeedConnection(): { url?: string; source: string } {
  const candidates = [
    ['SEED_DATABASE_URL', process.env.SEED_DATABASE_URL],
    ['MIGRATION_DATABASE_URL', process.env.MIGRATION_DATABASE_URL],
    ['DIRECT_URL', process.env.DIRECT_URL],
  ] as const

  for (const [name, value] of candidates) {
    if (value) return { url: value, source: name }
  }
  return { source: 'DATABASE_URL (Prisma datasource default)' }
}

const seedConnection = resolveSeedConnection()

/** The role a connection authenticates as. Never returns any other part. */
function roleOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    const username = new URL(url).username
    return username ? decodeURIComponent(username).split('.')[0] : null
  } catch {
    return null
  }
}

const seedRole = roleOf(seedConnection.url)
console.log(
  `🔌 Seed connection: ${seedConnection.source}` +
    (seedRole ? ` (role=${seedRole})` : ''),
)

// Built as a single options object so the union of "with datasource" and
// "without" does not widen past what PrismaClient accepts.
const prisma = seedConnection.url
  ? new PrismaClient({ datasources: { db: { url: seedConnection.url } } })
  : new PrismaClient()

const now = new Date()
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000)
const daysFromNow = (n: number) => new Date(now.getTime() + n * 86_400_000)

/** The canonical form the per-owner unique index is built on. */
const normalize = (email: string) => email.trim().toLowerCase()

/** Workspace-local calendar day, as the quota key stores it. */
const dayKey = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(at)

/**
 * Stands in for the approval fingerprint the application computes.
 *
 * The seed does not import the real snapshot helpers — it only needs a value
 * that is present and stable, so that an approved row satisfies the
 * "approved rows carry a snapshot" constraint. Re-approving through the UI
 * recomputes it properly.
 */
const snapshotOf = (parts: string[]) => `seed:${parts.join('|')}`

async function main() {
  console.log('🌱 Seeding development fixtures…\n')

  // ── Workspaces ────────────────────────────────────────────────────────────
  // Two tenants, with different timezones: the daily sender threshold resets at
  // local midnight, so a single-timezone fixture would hide that entirely.

  const northwind = await prisma.workspace.create({
    data: {
      name: 'Northwind Outreach',
      slug: 'northwind-outreach',
      plan: Plan.PRO,
      timezone: 'Australia/Sydney',
    },
  })

  const harbourline = await prisma.workspace.create({
    data: {
      name: 'Harbourline Partners',
      slug: 'harbourline-partners',
      plan: Plan.FREE,
      timezone: 'UTC',
    },
  })

  console.log(`✅ Workspaces: ${northwind.name}, ${harbourline.name}`)

  // ── Users ─────────────────────────────────────────────────────────────────

  const [adminHash, userHash] = await Promise.all([
    bcrypt.hash('Admin123!', 12),
    bcrypt.hash('User123!', 12),
  ])

  const ada = await prisma.user.create({
    data: {
      email: 'ada.admin@example.invalid',
      passwordHash: adminHash,
      name: 'Ada Ostrowski',
      role: Role.ADMIN,
      workspaceId: northwind.id,
      emailVerified: true,
    },
  })

  const raf = await prisma.user.create({
    data: {
      email: 'raf.rep@example.invalid',
      passwordHash: userHash,
      name: 'Raf Mendel',
      role: Role.USER,
      workspaceId: northwind.id,
      emailVerified: true,
    },
  })

  const mira = await prisma.user.create({
    data: {
      email: 'mira.rep@example.invalid',
      passwordHash: userHash,
      name: 'Mira Halvorsen',
      role: Role.USER,
      workspaceId: northwind.id,
      emailVerified: true,
    },
  })

  const bo = await prisma.user.create({
    data: {
      email: 'bo.admin@example.invalid',
      passwordHash: adminHash,
      name: 'Bo Ferreira',
      role: Role.ADMIN,
      workspaceId: harbourline.id,
      emailVerified: true,
    },
  })

  const sena = await prisma.user.create({
    data: {
      email: 'sena.rep@example.invalid',
      passwordHash: userHash,
      name: 'Sena Adeyemi',
      role: Role.USER,
      workspaceId: harbourline.id,
      emailVerified: true,
    },
  })

  console.log(`✅ Users: 5 (2 admins, 3 members) across 2 workspaces`)

  // ── Sender accounts ───────────────────────────────────────────────────────
  // `ownerId` is the assignment: a member may only send through a sender
  // assigned to them. `User.defaultSenderAccountId` is the one picked by
  // default. Mira deliberately has an assigned sender and no default set, so
  // the "choose a sender" path is reachable in a seeded database.

  const tetragenuis = await prisma.brand.create({ data: { workspaceId: northwind.id, name: 'Tetragenuis', slug: 'tetragenuis' } })
  const pentium = await prisma.brand.create({ data: { workspaceId: northwind.id, name: 'Pentium Solution', slug: 'pentium-solution' } })
  const tetrcpa = await prisma.brand.create({ data: { workspaceId: northwind.id, name: 'TETRCPA', slug: 'tetrcpa' } })
  const harbourBrand = await prisma.brand.create({ data: { workspaceId: harbourline.id, name: 'Harbourline', slug: 'harbourline' } })
  await prisma.brandMembership.createMany({ data: [
    { workspaceId: northwind.id, brandId: tetragenuis.id, userId: raf.id },
    { workspaceId: northwind.id, brandId: pentium.id, userId: mira.id },
    { workspaceId: northwind.id, brandId: tetrcpa.id, userId: mira.id },
    { workspaceId: harbourline.id, brandId: harbourBrand.id, userId: sena.id },
  ] })
  const cpaLead = await prisma.lead.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, ownerId: mira.id,
    firstName: 'Dana', lastName: 'Brand fixture', company: 'Example',
    email: 'dana.fields@contoso.example', normalizedEmail: 'dana.fields@contoso.example',
  } })

  const northwindSender = await prisma.senderAccount.create({
    data: { brandId: tetragenuis.id,
      email: 'outreach@northwind.example',
      name: 'Northwind Outreach',
      warmupStatus: WarmupStatus.WARM,
      dailyLimit: 100,
      dailySent: 2,
      ownerId: ada.id,
      workspaceId: northwind.id,
    },
  })

  const rafSender = await prisma.senderAccount.create({
    data: { brandId: tetragenuis.id,
      email: 'raf@northwind.example',
      name: 'Raf Mendel',
      warmupStatus: WarmupStatus.WARM,
      dailyLimit: 50,
      dailySent: 3,
      ownerId: raf.id,
      workspaceId: northwind.id,
    },
  })

  const miraSender = await prisma.senderAccount.create({
    data: { brandId: pentium.id,
      email: 'mira@northwind.example',
      name: 'Mira Halvorsen',
      warmupStatus: WarmupStatus.WARMING,
      dailyLimit: 25,
      dailySent: 0,
      ownerId: mira.id,
      workspaceId: northwind.id,
    },
  })

  const harbourSender = await prisma.senderAccount.create({
    data: { brandId: harbourBrand.id,
      email: 'hello@harbourline.example',
      name: 'Harbourline Partners',
      warmupStatus: WarmupStatus.COLD,
      dailyLimit: 25,
      dailySent: 1,
      ownerId: sena.id,
      workspaceId: harbourline.id,
    },
  })

  await prisma.user.update({
    where: { id: ada.id },
    data: { defaultSenderAccountId: northwindSender.id },
  })
  await prisma.user.update({
    where: { id: raf.id },
    data: { defaultSenderAccountId: rafSender.id },
  })
  await prisma.user.update({
    where: { id: sena.id },
    data: { defaultSenderAccountId: harbourSender.id },
  })

  console.log('✅ Sender accounts: 4 assigned, 3 set as defaults (Mira has none)')

  // ── Templates ─────────────────────────────────────────────────────────────

  const introTemplate = await prisma.emailTemplate.create({
    data: { brandId: tetragenuis.id,
      name: 'Intro — logistics',
      subject: 'Quick question about {{company}} shipping',
      body:
        'Hi {{firstName}},\n\n' +
        'I work with logistics teams at companies like {{company}} on reducing ' +
        'per-shipment handling time.\n\n' +
        'Worth a short conversation?\n\n{{senderName}}',
      variables: ['firstName', 'company', 'senderName'],
      ownerId: ada.id,
      workspaceId: northwind.id,
    },
  })

  const nudgeTemplate = await prisma.emailTemplate.create({
    data: { brandId: tetragenuis.id,
      name: 'Follow-up — gentle nudge',
      subject: 'Re: Quick question about {{company}} shipping',
      body:
        'Hi {{firstName}},\n\nBringing this back to the top of your inbox in case ' +
        'it got buried. Happy to close the loop either way.\n\n{{senderName}}',
      variables: ['firstName', 'company', 'senderName'],
      ownerId: raf.id,
      workspaceId: northwind.id,
    },
  })

  await prisma.emailTemplate.create({
    data: { brandId: harbourBrand.id,
      name: 'Partner intro',
      subject: 'Introduction from Harbourline',
      body: 'Hello {{firstName}},\n\nA short note about {{company}}.\n\n{{senderName}}',
      variables: ['firstName', 'company', 'senderName'],
      ownerId: bo.id,
      workspaceId: harbourline.id,
    },
  })

  console.log('✅ Templates: 3')

  // ── Leads ─────────────────────────────────────────────────────────────────
  //
  // The point of this block is the tenant rule. `dana.fields@contoso.example`
  // appears three times:
  //
  //   • owned by Raf in Northwind    — allowed
  //   • owned by Mira in Northwind   — allowed: different members are separate
  //                                    relationships with separate conversations
  //   • owned by Sena in Harbourline — allowed: different workspace entirely
  //
  // What the unique index forbids is the fourth case — one member owning it
  // twice — including under a different casing, which is why the first one is
  // stored with mixed case and a normalized form that differs from it.

  const danaRaf = await prisma.lead.create({
    data: { brandId: tetragenuis.id,
      firstName: 'Dana',
      lastName: 'Fields',
      email: 'Dana.Fields@Contoso.example',
      normalizedEmail: normalize('Dana.Fields@Contoso.example'),
      company: 'Contoso Freight',
      country: 'Australia',
      stage: Stage.CONTACTED,
      score: 72,
      tags: ['logistics', 'inbound'],
      lastContact: daysAgo(4),
      ownerId: raf.id,
      workspaceId: northwind.id,
    },
  })

  const danaMira = await prisma.lead.create({
    data: { brandId: pentium.id,
      firstName: 'Dana',
      lastName: 'Fields',
      email: 'dana.fields@contoso.example',
      normalizedEmail: normalize('dana.fields@contoso.example'),
      company: 'Contoso Freight',
      country: 'Australia',
      stage: Stage.NEW,
      score: 55,
      notes: 'Same address as Raf’s lead. Deliberate: separate relationship.',
      ownerId: mira.id,
      workspaceId: northwind.id,
    },
  })

  const omar = await prisma.lead.create({
    data: { brandId: tetragenuis.id,
      firstName: 'Omar',
      lastName: 'Reyes',
      email: 'omar.reyes@fabrikam.example',
      normalizedEmail: normalize('omar.reyes@fabrikam.example'),
      company: 'Fabrikam Logistics',
      country: 'New Zealand',
      stage: Stage.REPLIED,
      score: 88,
      qualification: LeadQualification.QUALIFIED,
      repliedAt: daysAgo(2),
      replyHandled: false,
      lastContact: daysAgo(6),
      ownerId: raf.id,
      workspaceId: northwind.id,
    },
  })

  const lena = await prisma.lead.create({
    data: { brandId: pentium.id,
      firstName: 'Lena',
      lastName: 'Hart',
      email: 'lena.hart@tailspin.example',
      normalizedEmail: normalize('lena.hart@tailspin.example'),
      company: 'Tailspin Toys',
      stage: Stage.CONTACTED,
      score: 40,
      unsubscribed: true,
      unsubscribedAt: daysAgo(1),
      lastContact: daysAgo(5),
      ownerId: mira.id,
      workspaceId: northwind.id,
    },
  })

  const pia = await prisma.lead.create({
    data: { brandId: tetragenuis.id,
      firstName: 'Pia',
      lastName: 'Novak',
      email: 'pia.novak@adventure.example',
      normalizedEmail: normalize('pia.novak@adventure.example'),
      company: 'Adventure Works',
      stage: Stage.CONTACTED,
      score: 61,
      lastContact: daysAgo(1),
      ownerId: ada.id,
      workspaceId: northwind.id,
    },
  })

  const danaSena = await prisma.lead.create({
    data: { brandId: harbourBrand.id,
      firstName: 'Dana',
      lastName: 'Fields',
      email: 'dana.fields@contoso.example',
      normalizedEmail: normalize('dana.fields@contoso.example'),
      company: 'Contoso Freight',
      stage: Stage.CONTACTED,
      score: 50,
      lastContact: daysAgo(3),
      ownerId: sena.id,
      workspaceId: harbourline.id,
    },
  })

  await prisma.lead.create({
    data: { brandId: harbourBrand.id,
      firstName: 'Theo',
      lastName: 'Lund',
      email: 'theo.lund@fourthcoffee.example',
      normalizedEmail: normalize('theo.lund@fourthcoffee.example'),
      company: 'Fourth Coffee',
      stage: Stage.NEW,
      score: 50,
      ownerId: bo.id,
      workspaceId: harbourline.id,
    },
  })

  console.log('✅ Leads: 7 — one normalized address owned by 3 different people')

  // Lena unsubscribed, so her address is suppressed for the whole workspace.
  await prisma.emailSuppression.create({
    data: {
      sourceBrandId: pentium.id,
      email: normalize('lena.hart@tailspin.example'),
      reason: 'unsubscribed',
      workspaceId: northwind.id,
    },
  })

  // ── Campaigns ─────────────────────────────────────────────────────────────
  // Neither is ACTIVE. One has never been reviewed; the other was approved and
  // then paused, which is the state where an edit must invalidate the approval.

  const draftCampaign = await prisma.campaign.create({
    data: { brandId: tetragenuis.id, senderBrandId: tetragenuis.id, templateBrandId: tetragenuis.id,
      name: 'Q3 freight operators',
      subject: 'Reducing handling time at {{company}}',
      body: 'Hi {{firstName}},\n\nA short note about handling time.\n\n{{senderName}}',
      status: CampaignStatus.DRAFT,
      dailyLimit: 40,
      followUpDays: 4,
      fromEmail: northwindSender.email,
      senderAccountId: northwindSender.id,
      templateId: introTemplate.id,
      ownerId: ada.id,
      workspaceId: northwind.id,
    },
  })

  const approvedPausedCampaign = await prisma.campaign.create({
    data: { brandId: tetragenuis.id, senderBrandId: tetragenuis.id,
      name: 'Regional carriers — paused',
      subject: 'Introduction from Northwind',
      body: 'Hi {{firstName}},\n\nWe work with carriers in your region.\n\n{{senderName}}',
      status: CampaignStatus.PAUSED,
      dailyLimit: 25,
      followUpDays: 3,
      fromEmail: rafSender.email,
      senderAccountId: rafSender.id,
      ownerId: raf.id,
      workspaceId: northwind.id,
      sent: 2,
      opened: 1,
      replied: 1,
      // Approved, then paused by a person. An edit from here invalidates the
      // approval: the snapshot no longer matches the live content.
      approvedAt: daysAgo(7),
      approvedById: ada.id,
      approvedSnapshot: snapshotOf(['Introduction from Northwind', 'v1', rafSender.id]),
    },
  })

  await prisma.campaignLead.createMany({
    data: [
      { brandId: danaRaf.brandId, campaignId: approvedPausedCampaign.id, leadId: danaRaf.id, status: 'SENT' },
      { brandId: omar.brandId, campaignId: approvedPausedCampaign.id, leadId: omar.id, status: 'REPLIED' },
      { brandId: pia.brandId, campaignId: draftCampaign.id, leadId: pia.id, status: 'PENDING' },
    ],
  })

  await prisma.followUpSequence.createMany({
    data: [
      {
        campaignId: approvedPausedCampaign.id,
        stepNumber: 1,
        delayDays: 0,
        subject: 'Introduction from Northwind',
        body: 'Hi {{firstName}},\n\nWe work with carriers in your region.\n\n{{senderName}}',
      },
      {
        campaignId: approvedPausedCampaign.id,
        stepNumber: 2,
        delayDays: 4,
        subject: 'Re: Introduction from Northwind',
        body: 'Hi {{firstName}},\n\nClosing the loop on this.\n\n{{senderName}}',
      },
    ],
  })

  console.log('✅ Campaigns: 2 (1 draft/unreviewed, 1 approved then paused)')

  // ── Batches ───────────────────────────────────────────────────────────────
  // A completed batch and a batch the owner paused. Neither can dispatch:
  // COMPLETED has no pending steps, and PAUSED_BY_USER is never overridden.

  const completedBatch = await prisma.outreachBatch.create({
    data: { brandId: tetragenuis.id, senderBrandId: tetragenuis.id,
      name: 'Freight operators — March',
      state: BatchState.COMPLETED,
      workspaceId: northwind.id,
      ownerId: raf.id,
      createdById: ada.id,
      senderAccountId: rafSender.id,
      scheduledAt: daysAgo(9),
      approvalVersion: 1,
      approvedAt: daysAgo(9),
      approvedById: ada.id,
      approvedSnapshot: snapshotOf(['freight-march', 'v1', rafSender.id]),
    },
  })

  const pausedBatch = await prisma.outreachBatch.create({
    data: { brandId: pentium.id, senderBrandId: pentium.id,
      name: 'Toy distributors — paused by owner',
      state: BatchState.PAUSED_BY_USER,
      workspaceId: northwind.id,
      ownerId: mira.id,
      createdById: mira.id,
      senderAccountId: miraSender.id,
      scheduledAt: daysAgo(3),
      approvalVersion: 1,
      approvedAt: daysAgo(3),
      approvedById: ada.id,
      approvedSnapshot: snapshotOf(['toy-distributors', 'v1', miraSender.id]),
      pausedReason: 'PAUSED_BY_USER',
    },
  })

  await prisma.batchStep.createMany({
    data: [
      {
        batchId: completedBatch.id,
        stepNumber: 1,
        delayDays: 0,
        templateId: introTemplate.id,
        subject: 'Quick question about {{company}} shipping',
        body: 'Hi {{firstName}},\n\nA question about handling time.\n\n{{senderName}}',
      },
      {
        batchId: completedBatch.id,
        stepNumber: 2,
        delayDays: 3,
        templateId: nudgeTemplate.id,
        subject: 'Re: Quick question about {{company}} shipping',
        body: 'Hi {{firstName}},\n\nBringing this back up.\n\n{{senderName}}',
      },
      {
        batchId: completedBatch.id,
        stepNumber: 3,
        delayDays: 5,
        subject: 'Closing the loop, {{firstName}}',
        body: 'Hi {{firstName}},\n\nLast note from me on this.\n\n{{senderName}}',
      },
      {
        batchId: pausedBatch.id,
        stepNumber: 1,
        delayDays: 0,
        subject: 'Introduction — {{company}}',
        body: 'Hi {{firstName}},\n\nA short introduction.\n\n{{senderName}}',
      },
      {
        batchId: pausedBatch.id,
        stepNumber: 2,
        delayDays: 4,
        subject: 'Re: Introduction — {{company}}',
        body: 'Hi {{firstName}},\n\nFollowing up.\n\n{{senderName}}',
      },
    ],
  })

  await prisma.batchApproval.createMany({
    data: [
      {
        batchId: completedBatch.id,
        version: 1,
        snapshot: snapshotOf(['freight-march', 'v1', rafSender.id]),
        sequenceJson: [
          { stepNumber: 1, delayDays: 0, subject: 'Quick question about {{company}} shipping' },
          { stepNumber: 2, delayDays: 3, subject: 'Re: Quick question about {{company}} shipping' },
          { stepNumber: 3, delayDays: 5, subject: 'Closing the loop, {{firstName}}' },
        ],
        approvedById: ada.id,
        approvedAt: daysAgo(9),
      },
      {
        batchId: pausedBatch.id,
        version: 1,
        snapshot: snapshotOf(['toy-distributors', 'v1', miraSender.id]),
        sequenceJson: [
          { stepNumber: 1, delayDays: 0, subject: 'Introduction — {{company}}' },
          { stepNumber: 2, delayDays: 4, subject: 'Re: Introduction — {{company}}' },
        ],
        approvedById: ada.id,
        approvedAt: daysAgo(3),
      },
    ],
  })

  const danaRecipient = await prisma.batchRecipient.create({
    data: { brandId: danaRaf.brandId,
      batchId: completedBatch.id,
      leadId: danaRaf.id,
      leadEmail: danaRaf.email,
      leadName: 'Dana Fields',
      leadCompany: 'Contoso Freight',
    },
  })

  const omarRecipient = await prisma.batchRecipient.create({
    data: { brandId: omar.brandId,
      batchId: completedBatch.id,
      leadId: omar.id,
      leadEmail: omar.email,
      leadName: 'Omar Reyes',
      leadCompany: 'Fabrikam Logistics',
      stopReason: 'LEAD_REPLIED',
    },
  })

  const danaMiraRecipient = await prisma.batchRecipient.create({
    data: { brandId: danaMira.brandId,
      batchId: pausedBatch.id,
      leadId: danaMira.id,
      leadEmail: danaMira.email,
      leadName: 'Dana Fields',
      leadCompany: 'Contoso Freight',
    },
  })

  console.log('✅ Batches: 2 (1 completed, 1 paused by its owner), 5 steps, 2 approvals')

  // ── Historical email, with attribution frozen at send time ────────────────
  //
  // `sentById` and `ownerId` are recorded here and are never rewritten by a
  // later reassignment — that is the whole point of storing both. `from` is
  // stored too, so the record still says who sent it after a sender account is
  // deleted and `senderAccountId` becomes null.

  const e1 = await prisma.emailLog.create({
    data: { brandId: danaRaf.brandId,
      to: danaRaf.email,
      from: `"${rafSender.name}" <${rafSender.email}>`,
      subject: 'Quick question about Contoso Freight shipping',
      body: 'Hi Dana,\n\nA question about handling time.\n\nRaf Mendel',
      status: EmailStatus.OPENED,
      openedAt: daysAgo(8),
      leadId: danaRaf.id,
      sentById: raf.id,
      ownerId: raf.id,
      workspaceId: northwind.id,
      senderAccountId: rafSender.id,
      source: EmailSource.SEQUENCE_INITIAL,
      batchId: completedBatch.id,
      batchStepNumber: 1,
      provider: 'brevo',
      outcome: SendOutcome.ACCEPTED,
      providerMessageId: 'seed-brevo-0001',
      idempotencyKey: `seq:${completedBatch.id}:${danaRecipient.id}:1:v1`,
      unsubscribeToken: 'seed-unsub-token-0001',
      createdAt: daysAgo(9),
    },
  })

  const e2 = await prisma.emailLog.create({
    data: { brandId: danaRaf.brandId,
      to: danaRaf.email,
      from: `"${rafSender.name}" <${rafSender.email}>`,
      subject: 'Re: Quick question about Contoso Freight shipping',
      body: 'Hi Dana,\n\nBringing this back up.\n\nRaf Mendel',
      status: EmailStatus.SENT,
      leadId: danaRaf.id,
      sentById: raf.id,
      ownerId: raf.id,
      workspaceId: northwind.id,
      senderAccountId: rafSender.id,
      source: EmailSource.SEQUENCE_FOLLOWUP,
      batchId: completedBatch.id,
      batchStepNumber: 2,
      inReplyToEmailLogId: e1.id,
      provider: 'brevo',
      outcome: SendOutcome.ACCEPTED,
      providerMessageId: 'seed-brevo-0002',
      idempotencyKey: `seq:${completedBatch.id}:${danaRecipient.id}:2:v1`,
      unsubscribeToken: 'seed-unsub-token-0002',
      createdAt: daysAgo(6),
    },
  })

  const e3 = await prisma.emailLog.create({
    data: { brandId: omar.brandId,
      to: omar.email,
      from: `"${rafSender.name}" <${rafSender.email}>`,
      subject: 'Quick question about Fabrikam Logistics shipping',
      body: 'Hi Omar,\n\nA question about handling time.\n\nRaf Mendel',
      status: EmailStatus.REPLIED,
      repliedAt: daysAgo(2),
      leadId: omar.id,
      sentById: raf.id,
      ownerId: raf.id,
      workspaceId: northwind.id,
      senderAccountId: rafSender.id,
      source: EmailSource.SEQUENCE_INITIAL,
      batchId: completedBatch.id,
      batchStepNumber: 1,
      provider: 'brevo',
      outcome: SendOutcome.ACCEPTED,
      providerMessageId: 'seed-brevo-0003',
      idempotencyKey: `seq:${completedBatch.id}:${omarRecipient.id}:1:v1`,
      unsubscribeToken: 'seed-unsub-token-0003',
      createdAt: daysAgo(6),
    },
  })

  // An admin sending on a member's behalf. `sentById` and `ownerId` stay with
  // the member; `actingUserId` records who actually pressed the button.
  await prisma.emailLog.create({
    data: { brandId: lena.brandId,
      to: lena.email,
      from: `"${miraSender.name}" <${miraSender.email}>`,
      subject: 'Introduction — Tailspin Toys',
      body: 'Hi Lena,\n\nA short introduction.\n\nMira Halvorsen',
      status: EmailStatus.SENT,
      leadId: lena.id,
      sentById: mira.id,
      ownerId: mira.id,
      actingUserId: ada.id,
      workspaceId: northwind.id,
      senderAccountId: miraSender.id,
      source: EmailSource.MANUAL,
      provider: 'resend',
      outcome: SendOutcome.ACCEPTED,
      providerMessageId: 'seed-resend-0004',
      idempotencyKey: `manual:${lena.id}:${ada.id}:seed-0004`,
      unsubscribeToken: 'seed-unsub-token-0004',
      createdAt: daysAgo(5),
    },
  })

  // The case the reconciliation queue exists for: the provider call did not
  // complete cleanly, so the message may or may not have been accepted. It is
  // recorded as UNCERTAIN, it is never retried automatically, and its reserved
  // capacity stays held — see the SenderDayUsage row below.
  await prisma.emailLog.create({
    data: { brandId: pia.brandId,
      to: pia.email,
      from: `"${northwindSender.name}" <${northwindSender.email}>`,
      subject: 'Reducing handling time at Adventure Works',
      body: 'Hi Pia,\n\nA short note about handling time.\n\nAda Ostrowski',
      status: EmailStatus.FAILED,
      leadId: pia.id,
      sentById: ada.id,
      ownerId: ada.id,
      workspaceId: northwind.id,
      senderAccountId: northwindSender.id,
      source: EmailSource.MANUAL,
      provider: null,
      outcome: SendOutcome.UNCERTAIN,
      uncertainAt: daysAgo(1),
      providerMessageId: null,
      idempotencyKey: `manual:${pia.id}:${ada.id}:seed-0005`,
      createdAt: daysAgo(1),
    },
  })

  await prisma.emailLog.create({
    data: { brandId: danaSena.brandId,
      to: danaSena.email,
      from: `"${harbourSender.name}" <${harbourSender.email}>`,
      subject: 'Introduction from Harbourline',
      body: 'Hello Dana,\n\nA short note.\n\nSena Adeyemi',
      status: EmailStatus.SENT,
      leadId: danaSena.id,
      sentById: sena.id,
      ownerId: sena.id,
      workspaceId: harbourline.id,
      senderAccountId: harbourSender.id,
      source: EmailSource.MANUAL,
      provider: 'resend',
      outcome: SendOutcome.ACCEPTED,
      providerMessageId: 'seed-resend-0006',
      idempotencyKey: `manual:${danaSena.id}:${sena.id}:seed-0006`,
      unsubscribeToken: 'seed-unsub-token-0006',
      createdAt: daysAgo(3),
    },
  })

  console.log('✅ Email logs: 6 (1 admin-on-behalf, 1 awaiting reconciliation)')

  // ── Recipient step state ──────────────────────────────────────────────────

  await prisma.batchRecipientStep.createMany({
    data: [
      { brandId: danaRecipient.brandId,
        recipientId: danaRecipient.id,
        stepNumber: 1,
        state: RecipientStepState.SENT,
        emailLogId: e1.id,
        sentAt: daysAgo(9),
        dueAt: daysAgo(9),
      },
      { brandId: danaRecipient.brandId,
        recipientId: danaRecipient.id,
        stepNumber: 2,
        state: RecipientStepState.SENT,
        emailLogId: e2.id,
        sentAt: daysAgo(6),
        dueAt: daysAgo(6),
      },
      { brandId: danaRecipient.brandId,
        recipientId: danaRecipient.id,
        stepNumber: 3,
        state: RecipientStepState.SKIPPED,
        stopReason: 'BATCH_COMPLETED',
      },
      { brandId: omarRecipient.brandId,
        recipientId: omarRecipient.id,
        stepNumber: 1,
        state: RecipientStepState.SENT,
        emailLogId: e3.id,
        sentAt: daysAgo(6),
        dueAt: daysAgo(6),
      },
      // Answering ends the rest of the sequence: someone who replied should not
      // keep receiving cold outreach.
      { brandId: omarRecipient.brandId,
        recipientId: omarRecipient.id,
        stepNumber: 2,
        state: RecipientStepState.SKIPPED,
        stopReason: 'LEAD_REPLIED',
      },
      { brandId: omarRecipient.brandId,
        recipientId: omarRecipient.id,
        stepNumber: 3,
        state: RecipientStepState.SKIPPED,
        stopReason: 'LEAD_REPLIED',
      },
      // The paused batch: step 1 never went out, and its due time is in the
      // future so a worker would not pick it up even if the batch resumed.
      { brandId: danaMiraRecipient.brandId,
        recipientId: danaMiraRecipient.id,
        stepNumber: 1,
        state: RecipientStepState.PENDING,
        dueAt: daysFromNow(3),
      },
      { brandId: danaMiraRecipient.brandId, recipientId: danaMiraRecipient.id, stepNumber: 2, state: RecipientStepState.PENDING },
    ],
  })

  // ── Replies, from both sources ────────────────────────────────────────────
  //
  // A reply is resolved through `emailLogId` — the exact message it answers —
  // never by matching the recipient address. That is what keeps Raf's and
  // Mira's conversations with the same address apart.

  await prisma.leadReply.create({
    data: { brandId: omar.brandId,
      workspaceId: northwind.id,
      leadId: omar.id,
      emailLogId: e3.id,
      fromEmail: omar.email,
      subject: 'Re: Quick question about Fabrikam Logistics shipping',
      bodyText: 'Interested — can you send times for next week?',
      receivedAt: daysAgo(2),
      providerMessageId: 'seed-inbound-0001',
      source: ReplySource.PROVIDER,
      handled: false,
    },
  })

  // Recorded by a person, from a conversation that happened elsewhere. It has
  // no provider id, and metrics count it separately from a confirmed reply.
  await prisma.leadReply.create({
    data: { brandId: danaRaf.brandId,
      workspaceId: northwind.id,
      leadId: danaRaf.id,
      emailLogId: e2.id,
      fromEmail: danaRaf.email,
      subject: 'Called back',
      bodyText: 'Spoke on the phone; asked us to follow up after their Q3 close.',
      receivedAt: daysAgo(4),
      providerMessageId: null,
      source: ReplySource.MANUAL,
      recordedByUserId: raf.id,
      handled: true,
      handledAt: daysAgo(4),
    },
  })

  console.log('✅ Replies: 2 (1 provider-matched, 1 recorded by a person)')

  // ── Work items — every one terminal ───────────────────────────────────────
  //
  // A worker claims rows in PENDING or an expired CLAIMED whose `runAfter` has
  // passed. Nothing below matches that, by construction. No holder or lease is
  // set on any of them, which is also what the lease-consistency constraint
  // requires of a row that is not CLAIMED.

  await prisma.sendWorkItem.createMany({
    data: [
      { brandId: danaRaf.brandId,
        workspaceId: northwind.id,
        ownerId: raf.id,
        leadId: danaRaf.id,
        senderAccountId: rafSender.id,
        batchId: completedBatch.id,
        batchStepNumber: 1,
        approvalVersion: 1,
        source: EmailSource.SEQUENCE_INITIAL,
        subject: 'Quick question about Contoso Freight shipping',
        body: 'Hi Dana,\n\nA question about handling time.\n\nRaf Mendel',
        state: WorkItemState.SUCCEEDED,
        runAfter: daysAgo(9),
        attempts: 1,
        emailLogId: e1.id,
        idempotencyKey: `seq:${completedBatch.id}:${danaRecipient.id}:1:v1`,
      },
      { brandId: omar.brandId,
        workspaceId: northwind.id,
        ownerId: raf.id,
        leadId: omar.id,
        senderAccountId: rafSender.id,
        batchId: completedBatch.id,
        batchStepNumber: 1,
        approvalVersion: 1,
        source: EmailSource.SEQUENCE_INITIAL,
        subject: 'Quick question about Fabrikam Logistics shipping',
        body: 'Hi Omar,\n\nA question about handling time.\n\nRaf Mendel',
        state: WorkItemState.SUCCEEDED,
        runAfter: daysAgo(6),
        attempts: 1,
        emailLogId: e3.id,
        idempotencyKey: `seq:${completedBatch.id}:${omarRecipient.id}:1:v1`,
      },
      { brandId: danaMira.brandId,
        workspaceId: northwind.id,
        ownerId: mira.id,
        leadId: danaMira.id,
        senderAccountId: miraSender.id,
        batchId: pausedBatch.id,
        batchStepNumber: 1,
        approvalVersion: 1,
        source: EmailSource.SEQUENCE_INITIAL,
        subject: 'Introduction — Contoso Freight',
        body: 'Hi Dana,\n\nA short introduction.\n\nMira Halvorsen',
        state: WorkItemState.CANCELLED,
        runAfter: daysAgo(3),
        attempts: 0,
        lastError: 'Batch PAUSED_BY_USER',
        idempotencyKey: `seq:${pausedBatch.id}:${danaMiraRecipient.id}:1:v1`,
      },
    ],
  })

  console.log('✅ Work items: 3, all terminal — nothing is dispatchable')

  // ── Sender-day counters ───────────────────────────────────────────────────
  // Ada's row keeps one unit reserved and not accepted: that is the capacity
  // still held by the uncertain send above, and it is deliberately not
  // released, because the message may have gone out.

  const today = dayKey(now, northwind.timezone)

  await prisma.senderDayUsage.createMany({
    data: [
      {
        workspaceId: northwind.id,
        userId: raf.id,
        senderAccountId: rafSender.id,
        day: today,
        reserved: 0,
        accepted: 3,
      },
      {
        workspaceId: northwind.id,
        userId: ada.id,
        senderAccountId: northwindSender.id,
        day: today,
        reserved: 1,
        accepted: 1,
      },
    ],
  })

  // ── Notifications ─────────────────────────────────────────────────────────
  // Written once per recipient, so read state is genuinely per person: the
  // admin copy of the reply notice is a separate row from the owner's.

  await prisma.notification.createMany({
    data: [
      { brandId: tetragenuis.id,
        workspaceId: northwind.id,
        userId: raf.id,
        type: 'LEAD_REPLIED',
        severity: 'SUCCESS',
        title: 'Omar Reyes replied',
        message: 'Fabrikam Logistics answered your first message.',
        href: `/leads/${omar.id}`,
        dedupeKey: `reply:${omar.id}:seed`,
        read: false,
        createdAt: daysAgo(2),
      },
      { brandId: tetragenuis.id,
        workspaceId: northwind.id,
        userId: ada.id,
        type: 'LEAD_REPLIED',
        severity: 'SUCCESS',
        title: 'Omar Reyes replied',
        message: 'Fabrikam Logistics answered Raf Mendel’s first message.',
        href: `/leads/${omar.id}`,
        actorId: raf.id,
        actorName: 'Raf Mendel',
        dedupeKey: `reply:${omar.id}:seed:admin`,
        read: false,
        createdAt: daysAgo(2),
      },
      { brandId: pentium.id,
        workspaceId: northwind.id,
        userId: mira.id,
        type: 'BATCH_PAUSED',
        severity: 'WARNING',
        title: 'Toy distributors paused',
        message: 'You paused this sequence. Nothing further will be sent until you resume it.',
        href: `/batches/${pausedBatch.id}`,
        dedupeKey: `batch-paused:${pausedBatch.id}:seed`,
        read: true,
        readAt: daysAgo(2),
        createdAt: daysAgo(3),
      },
      { brandId: harbourBrand.id,
        workspaceId: harbourline.id,
        userId: bo.id,
        type: 'SENDER_WARMUP',
        severity: 'INFO',
        title: 'Sender still warming up',
        message: 'hello@harbourline.example is cold. Keep daily volume low for now.',
        href: '/sender-accounts',
        dedupeKey: `warmup:${harbourSender.id}:seed`,
        read: false,
        createdAt: daysAgo(1),
      },
    ],
  })

  console.log('✅ Notifications: 4 (per-recipient read state)')

  // ── One manual follow-up, deliberately not yet due ────────────────────────

  await prisma.followUp.create({
    data: { brandId: danaRaf.brandId,
      scheduledAt: daysFromNow(5),
      note: 'Dana asked us to come back after their Q3 close.',
      done: false,
      leadId: danaRaf.id,
      userId: raf.id,
    },
  })

  // ── A confirmed import ────────────────────────────────────────────────────
  // Confirmed, so it is inert: confirmation is claimed with
  // `WHERE confirmedAt IS NULL`, and this row can never be confirmed again.

  await prisma.leadImportPreview.create({
    data: { brandId: tetragenuis.id,
      workspaceId: northwind.id,
      createdById: ada.id,
      targetOwnerId: raf.id,
      fileName: 'freight-operators.xlsx',
      worksheetName: 'Sheet1',
      fileHash: 'seed-file-hash-0001',
      mappingJson: { firstName: 'A', lastName: 'B', email: 'C', company: 'D' },
      rowsJson: [
        { firstName: 'Dana', lastName: 'Fields', email: 'Dana.Fields@Contoso.example', company: 'Contoso Freight' },
        { firstName: 'Omar', lastName: 'Reyes', email: 'omar.reyes@fabrikam.example', company: 'Fabrikam Logistics' },
      ],
      summaryJson: { total: 2, valid: 2, invalid: 0, duplicates: 0 },
      confirmedAt: daysAgo(10),
      importedCount: 2,
      expiresAt: daysAgo(9),
    },
  })

  // ── Activity ──────────────────────────────────────────────────────────────

  await prisma.activityLog.createMany({
    data: [
      { brandId: tetragenuis.id,
        action: 'batch_approved',
        description: 'Ada Ostrowski approved “Freight operators — March” (version 1)',
        userId: ada.id,
        workspaceId: northwind.id,
        createdAt: daysAgo(9),
      },
      { brandId: tetragenuis.id,
        action: 'lead_replied',
        description: 'Omar Reyes from Fabrikam Logistics replied',
        userId: raf.id,
        workspaceId: northwind.id,
        leadId: omar.id,
        createdAt: daysAgo(2),
      },
      { brandId: pentium.id,
        action: 'lead_unsubscribed',
        description: 'Lena Hart unsubscribed; her address is now suppressed workspace-wide',
        userId: mira.id,
        workspaceId: northwind.id,
        leadId: lena.id,
        createdAt: daysAgo(1),
      },
      { brandId: pentium.id,
        action: 'batch_paused',
        description: 'Mira Halvorsen paused “Toy distributors”',
        userId: mira.id,
        workspaceId: northwind.id,
        createdAt: daysAgo(3),
      },
    ],
  })

  // A third business identity for the same member and normalized address.
  // These records are drafts/history only; no SendWorkItem is created.
  const cpaSender = await prisma.senderAccount.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, ownerId: mira.id,
    email: 'outreach@tetrcpa.example', name: 'TETRCPA', isActive: false,
  } })
  const cpaTemplate = await prisma.emailTemplate.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, ownerId: mira.id,
    name: 'TETRCPA introduction', subject: 'Accounting at {{company}}', body: 'Hello {{firstName}}, a historical example.',
  } })
  const cpaCampaign = await prisma.campaign.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, ownerId: mira.id,
    name: 'TETRCPA accounting introduction', subject: cpaTemplate.subject, body: cpaTemplate.body,
    fromEmail: cpaSender.email, senderAccountId: cpaSender.id, senderBrandId: tetrcpa.id,
    templateId: cpaTemplate.id, templateBrandId: tetrcpa.id, status: CampaignStatus.DRAFT,
  } })
  await prisma.campaignLead.create({ data: { campaignId: cpaCampaign.id, leadId: cpaLead.id, brandId: tetrcpa.id } })
  await prisma.outreachBatch.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, ownerId: mira.id, createdById: mira.id,
    name: 'TETRCPA draft', state: BatchState.DRAFT, senderAccountId: cpaSender.id, senderBrandId: tetrcpa.id,
  } })
  const cpaLog = await prisma.emailLog.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, leadId: cpaLead.id, ownerId: mira.id, sentById: mira.id,
    to: cpaLead.email, from: cpaSender.email, subject: cpaTemplate.subject, body: cpaTemplate.body,
    senderAccountId: cpaSender.id, status: EmailStatus.REPLIED, outcome: SendOutcome.ACCEPTED,
    source: EmailSource.MANUAL, providerMessageId: 'seed-cpa-original', repliedAt: daysAgo(1),
  } })
  await prisma.leadReply.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, leadId: cpaLead.id, emailLogId: cpaLog.id,
    providerMessageId: 'seed-cpa-reply', source: ReplySource.PROVIDER, fromEmail: cpaLead.email,
    bodyText: 'This is a non-deliverable historical fixture.', receivedAt: daysAgo(1),
  } })
  await prisma.lead.update({ where: { id: cpaLead.id }, data: { repliedAt: daysAgo(1), stage: Stage.REPLIED } })
  await prisma.notification.create({ data: {
    workspaceId: northwind.id, brandId: tetrcpa.id, userId: mira.id, type: 'NEW_REPLY',
    title: 'TETRCPA reply', message: 'Historical fixture reply', href: `/leads/${cpaLead.id}`,
    dedupeKey: 'seed-cpa-reply-notification',
  } })
  // Same Brand and address, different owner: allowed by the four-part key.
  await prisma.lead.create({ data: {
    workspaceId: northwind.id, brandId: tetragenuis.id, ownerId: ada.id,
    firstName: 'Dana', lastName: 'Fields', company: 'Contoso Freight', email: danaRaf.email, normalizedEmail: danaRaf.normalizedEmail,
  } })

  console.log('\n🎉 Seed complete.\n')
  console.log('   Sign in with:')
  console.log('     ada.admin@example.invalid  / Admin123!   (admin, Northwind)')
  console.log('     raf.rep@example.invalid    / User123!    (member, Northwind)')
  console.log('     mira.rep@example.invalid   / User123!    (member, no default sender)')
  console.log('     bo.admin@example.invalid   / Admin123!   (admin, Harbourline)')
  console.log('     sena.rep@example.invalid   / User123!    (member, Harbourline)')
  console.log('\n   Nothing in this fixture is dispatchable: no PENDING work is due,')
  console.log('   no campaign is ACTIVE, and every address is unroutable by RFC.')
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
