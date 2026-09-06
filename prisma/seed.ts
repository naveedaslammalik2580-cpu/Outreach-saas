import { PrismaClient, Role, Plan, Stage, CampaignStatus, CampaignLeadStatus, EmailStatus, WarmupStatus } from '@prisma/client'
import bcrypt from 'bcryptjs'

// Mutating operation: require both database access and a seed-specific opt-in.
if (
  process.env.ALLOW_DATABASE_SEED !== 'true' ||
  process.env.DATABASE_OPERATIONS_ENABLED !== 'true'
) {
  console.error('[safety] Database seeding is disabled')
  process.exit(1)
}

const prisma = new PrismaClient()

const now = new Date()
const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000)
const daysFromNow = (n: number) => new Date(now.getTime() + n * 24 * 60 * 60 * 1000)

async function main() {
  console.log('🌱 Seeding database...')

  // ── 1. Workspace ──────────────────────────────────────────────────────────

  const workspace = await prisma.workspace.create({
    data: { name: 'Acme Outreach', slug: 'acme-outreach', plan: Plan.PRO },
  })
  console.log(`✅ Workspace: ${workspace.name} (${workspace.id})`)

  // ── 2. Users ──────────────────────────────────────────────────────────────

  const [adminHash, userHash] = await Promise.all([
    bcrypt.hash('Admin123!', 12),
    bcrypt.hash('User123!', 12),
  ])

  const admin = await prisma.user.create({
    data: {
      email: 'admin@outreach.com',
      passwordHash: adminHash,
      name: 'Alex Admin',
      role: Role.ADMIN,
      workspaceId: workspace.id,
    },
  })

  const sam = await prisma.user.create({
    data: {
      email: 'sam@outreach.com',
      passwordHash: userHash,
      name: 'Sam Sender',
      role: Role.USER,
      workspaceId: workspace.id,
    },
  })

  const jordan = await prisma.user.create({
    data: {
      email: 'jordan@outreach.com',
      passwordHash: userHash,
      name: 'Jordan Rep',
      role: Role.USER,
      workspaceId: workspace.id,
    },
  })

  console.log(`✅ Users: ${admin.name}, ${sam.name}, ${jordan.name}`)

  // ── 3. Sender Accounts ────────────────────────────────────────────────────

  const alexAccount = await prisma.senderAccount.create({
    data: {
      email: 'alex@acme.com',
      name: 'Alex Admin',
      warmupStatus: WarmupStatus.WARM,
      dailyLimit: 100,
      dailySent: 45,
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  const samAccount = await prisma.senderAccount.create({
    data: {
      email: 'sam@acme.com',
      name: 'Sam Sender',
      warmupStatus: WarmupStatus.WARMING,
      dailyLimit: 50,
      dailySent: 22,
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  const outreachAccount = await prisma.senderAccount.create({
    data: {
      email: 'outreach@acme.com',
      name: 'Acme Outreach',
      warmupStatus: WarmupStatus.COLD,
      dailyLimit: 20,
      dailySent: 5,
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  console.log(`✅ Sender accounts: ${alexAccount.email}, ${samAccount.email}, ${outreachAccount.email}`)

  // ── 4. Email Templates ────────────────────────────────────────────────────

  const initialTemplate = await prisma.emailTemplate.create({
    data: {
      name: 'Initial Outreach',
      subject: 'Quick question about {company}',
      body: 'Hi {firstName},\n\nI came across {company} and wanted to reach out. Would love to connect.\n\nBest, {senderName}',
      variables: ['firstName', 'company', 'senderName'],
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  const followUpTemplate = await prisma.emailTemplate.create({
    data: {
      name: 'Follow Up',
      subject: 'Following up — {company}',
      body: 'Hey {firstName},\n\nJust checking in on my previous email. Still interested in connecting?\n\nBest, {senderName}',
      variables: ['firstName', 'company', 'senderName'],
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  console.log(`✅ Templates: ${initialTemplate.name}, ${followUpTemplate.name}`)

  // ── 5. Leads (12 total) ───────────────────────────────────────────────────
  //   3 NEW, 3 CONTACTED, 2 REPLIED, 2 MEETING, 2 CLOSED
  //   2 unsubscribed, phone+linkedin on 6+

  const lead1 = await prisma.lead.create({
    data: {
      firstName: 'John', lastName: 'Smith', email: 'john@techcorp.com',
      company: 'TechCorp Inc', stage: Stage.NEW,
      phone: '+1-415-555-0101', linkedinUrl: 'https://linkedin.com/in/johnsmith',
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead2 = await prisma.lead.create({
    data: {
      firstName: 'Emily', lastName: 'Chen', email: 'emily@cloudbase.io',
      company: 'CloudBase', stage: Stage.NEW,
      phone: '+1-650-555-0102', linkedinUrl: 'https://linkedin.com/in/emilychen',
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  const lead3 = await prisma.lead.create({
    data: {
      firstName: 'Marcus', lastName: 'Webb', email: 'marcus@streamlineai.com',
      company: 'Streamline AI', stage: Stage.NEW,
      phone: '+1-408-555-0103',
      unsubscribed: true, unsubscribedAt: daysAgo(5),
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead4 = await prisma.lead.create({
    data: {
      firstName: 'Sarah', lastName: 'Miller', email: 'sarah@dataflow.co',
      company: 'DataFlow', stage: Stage.CONTACTED,
      phone: '+1-213-555-0104', linkedinUrl: 'https://linkedin.com/in/sarahmiller',
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  const lead5 = await prisma.lead.create({
    data: {
      firstName: 'Alex', lastName: 'Torres', email: 'alex@speedupsaas.com',
      company: 'SpeedUp SaaS', stage: Stage.CONTACTED,
      unsubscribed: true, unsubscribedAt: daysAgo(3),
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead6 = await prisma.lead.create({
    data: {
      firstName: 'Rachel', lastName: 'Kim', email: 'rachel@buildpro.io',
      company: 'BuildPro', stage: Stage.CONTACTED,
      linkedinUrl: 'https://linkedin.com/in/rachelkim',
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  const lead7 = await prisma.lead.create({
    data: {
      firstName: 'David', lastName: 'Park', email: 'david@nextscale.com',
      company: 'NextScale', stage: Stage.REPLIED,
      phone: '+1-510-555-0107', linkedinUrl: 'https://linkedin.com/in/davidpark',
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead8 = await prisma.lead.create({
    data: {
      firstName: 'Lisa', lastName: 'Johnson', email: 'lisa@automatehq.com',
      company: 'AutomateHQ', stage: Stage.REPLIED,
      linkedinUrl: 'https://linkedin.com/in/lisajohnson',
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  const lead9 = await prisma.lead.create({
    data: {
      firstName: 'Michael', lastName: 'Brown', email: 'michael@quickdeploy.io',
      company: 'QuickDeploy', stage: Stage.MEETING,
      phone: '+1-312-555-0109', linkedinUrl: 'https://linkedin.com/in/michaelbrown',
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead10 = await prisma.lead.create({
    data: {
      firstName: 'Priya', lastName: 'Patel', email: 'priya@innovatech.com',
      company: 'Innovatech', stage: Stage.MEETING,
      phone: '+1-617-555-0110',
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  const lead11 = await prisma.lead.create({
    data: {
      firstName: 'Chris', lastName: 'Davis', email: 'chris@funnelflow.com',
      company: 'FunnelFlow', stage: Stage.CLOSED,
      ownerId: sam.id, workspaceId: workspace.id,
    },
  })

  const lead12 = await prisma.lead.create({
    data: {
      firstName: 'Amy', lastName: 'Wilson', email: 'amy@converge.io',
      company: 'Converge Systems', stage: Stage.CLOSED,
      ownerId: jordan.id, workspaceId: workspace.id,
    },
  })

  console.log('✅ Leads: 12 created (3 NEW, 3 CONTACTED, 2 REPLIED, 2 MEETING, 2 CLOSED)')

  // ── 6. Campaigns ──────────────────────────────────────────────────────────

  const campaign1 = await prisma.campaign.create({
    data: {
      name: 'Q1 SaaS Outreach',
      subject: 'Quick question about {company}',
      body: 'Hi {firstName}, I came across {company} and wanted to connect. Best, Alex',
      status: CampaignStatus.ACTIVE,
      fromEmail: alexAccount.email,
      senderAccountId: alexAccount.id,
      templateId: initialTemplate.id,
      dailyLimit: 80,
      followUpDays: 3,
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  const campaign2 = await prisma.campaign.create({
    data: {
      name: 'Enterprise Follow-Up',
      subject: 'Following up — {company}',
      body: 'Hey {firstName}, just checking in on my previous email. Still interested? Best, Sam',
      status: CampaignStatus.DRAFT,
      fromEmail: samAccount.email,
      senderAccountId: samAccount.id,
      templateId: followUpTemplate.id,
      dailyLimit: 30,
      followUpDays: 5,
      ownerId: admin.id,
      workspaceId: workspace.id,
    },
  })

  console.log(`✅ Campaigns: ${campaign1.name} (ACTIVE), ${campaign2.name} (DRAFT)`)

  // ── 7. Campaign Leads ─────────────────────────────────────────────────────
  //   Campaign 1: 8 leads (2 PENDING, 2 SENT, 2 REPLIED, 1 BOUNCED, 1 UNSUBSCRIBED)
  //   Campaign 2: 4 leads (all PENDING)

  await prisma.campaignLead.createMany({
    data: [
      { campaignId: campaign1.id, leadId: lead1.id, status: CampaignLeadStatus.SENT },
      { campaignId: campaign1.id, leadId: lead2.id, status: CampaignLeadStatus.SENT },
      { campaignId: campaign1.id, leadId: lead3.id, status: CampaignLeadStatus.UNSUBSCRIBED },
      { campaignId: campaign1.id, leadId: lead4.id, status: CampaignLeadStatus.REPLIED },
      { campaignId: campaign1.id, leadId: lead5.id, status: CampaignLeadStatus.BOUNCED },
      { campaignId: campaign1.id, leadId: lead6.id, status: CampaignLeadStatus.REPLIED },
      { campaignId: campaign1.id, leadId: lead7.id, status: CampaignLeadStatus.PENDING },
      { campaignId: campaign1.id, leadId: lead8.id, status: CampaignLeadStatus.PENDING },
      { campaignId: campaign2.id, leadId: lead9.id, status: CampaignLeadStatus.PENDING },
      { campaignId: campaign2.id, leadId: lead10.id, status: CampaignLeadStatus.PENDING },
      { campaignId: campaign2.id, leadId: lead11.id, status: CampaignLeadStatus.PENDING },
      { campaignId: campaign2.id, leadId: lead12.id, status: CampaignLeadStatus.PENDING },
    ],
  })

  console.log('✅ Campaign leads: 8 in Campaign 1, 4 in Campaign 2')

  // ── 8. Follow-Up Sequences ────────────────────────────────────────────────

  const seq1 = await prisma.followUpSequence.create({
    data: {
      campaignId: campaign1.id,
      stepNumber: 1,
      delayDays: 3,
      subject: 'Following up',
      body: 'Hi {firstName}, just wanted to follow up on my previous email. Would love to hear your thoughts.',
    },
  })

  const seq2 = await prisma.followUpSequence.create({
    data: {
      campaignId: campaign1.id,
      stepNumber: 2,
      delayDays: 7,
      subject: 'Last check-in',
      body: 'Hey {firstName}, this will be my last outreach. Happy to connect whenever the time is right.',
    },
  })

  console.log(`✅ Follow-up sequences: step ${seq1.stepNumber} (${seq1.delayDays}d), step ${seq2.stepNumber} (${seq2.delayDays}d)`)

  // ── 9. Email Logs (10) ────────────────────────────────────────────────────

  await prisma.emailLog.createMany({
    data: [
      {
        to: lead1.email, from: alexAccount.email,
        subject: 'Quick question about TechCorp Inc', body: 'Hi John...',
        status: EmailStatus.SENT,
        leadId: lead1.id, sentById: admin.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead2.email, from: alexAccount.email,
        subject: 'Quick question about CloudBase', body: 'Hi Emily...',
        status: EmailStatus.OPENED, openedAt: daysAgo(2),
        leadId: lead2.id, sentById: admin.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead4.email, from: alexAccount.email,
        subject: 'Quick question about DataFlow', body: 'Hi Sarah...',
        status: EmailStatus.OPENED, openedAt: daysAgo(3),
        leadId: lead4.id, sentById: sam.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead6.email, from: alexAccount.email,
        subject: 'Quick question about BuildPro', body: 'Hi Rachel...',
        status: EmailStatus.REPLIED, openedAt: daysAgo(4), repliedAt: daysAgo(3),
        leadId: lead6.id, sentById: sam.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead7.email, from: alexAccount.email,
        subject: 'Quick question about NextScale', body: 'Hi David...',
        status: EmailStatus.REPLIED, openedAt: daysAgo(5), repliedAt: daysAgo(4),
        leadId: lead7.id, sentById: sam.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead5.email, from: alexAccount.email,
        subject: 'Quick question about SpeedUp SaaS', body: 'Hi Alex...',
        status: EmailStatus.BOUNCED, bouncedAt: daysAgo(1),
        leadId: lead5.id, sentById: admin.id,
        campaignId: campaign1.id, senderAccountId: alexAccount.id,
      },
      {
        to: lead3.email, from: samAccount.email,
        subject: 'Quick question about Streamline AI', body: 'Hi Marcus...',
        status: EmailStatus.FAILED,
        leadId: lead3.id, sentById: sam.id,
        senderAccountId: samAccount.id,
      },
      {
        to: lead9.email, from: samAccount.email,
        subject: 'Following up — QuickDeploy', body: 'Hey Michael...',
        status: EmailStatus.SENT,
        leadId: lead9.id, sentById: jordan.id,
        senderAccountId: samAccount.id,
      },
      {
        to: lead10.email, from: samAccount.email,
        subject: 'Quick question about Innovatech', body: 'Hi Priya...',
        status: EmailStatus.OPENED, openedAt: daysAgo(1),
        leadId: lead10.id, sentById: jordan.id,
        senderAccountId: samAccount.id,
      },
      {
        to: lead8.email, from: alexAccount.email,
        subject: 'Quick question about AutomateHQ', body: 'Hi Lisa...',
        status: EmailStatus.REPLIED, openedAt: daysAgo(6), repliedAt: daysAgo(5),
        leadId: lead8.id, sentById: jordan.id,
        senderAccountId: alexAccount.id,
      },
    ],
  })

  console.log('✅ Email logs: 10 created (mixed statuses)')

  // ── 10. Follow-Ups (6) ────────────────────────────────────────────────────
  //   3 done, 3 pending; 2 linked to seq1, 4 standalone

  await prisma.followUp.createMany({
    data: [
      {
        scheduledAt: daysAgo(4), done: true, completedAt: daysAgo(3),
        leadId: lead1.id, userId: sam.id, sequenceId: seq1.id,
        note: 'Sent follow-up — no response yet',
      },
      {
        scheduledAt: daysAgo(3), done: true, completedAt: daysAgo(2),
        leadId: lead2.id, userId: jordan.id, sequenceId: seq1.id,
        note: 'Reached out again via LinkedIn',
      },
      {
        scheduledAt: daysAgo(2), done: true, completedAt: daysAgo(1),
        leadId: lead4.id, userId: jordan.id,
        note: 'Confirmed meeting time',
      },
      {
        scheduledAt: daysFromNow(1), done: false,
        leadId: lead7.id, userId: sam.id,
        note: 'Schedule demo call',
      },
      {
        scheduledAt: daysFromNow(3), done: false,
        leadId: lead9.id, userId: sam.id,
        note: 'Send pricing deck',
      },
      {
        scheduledAt: daysFromNow(2), done: false,
        leadId: lead10.id, userId: jordan.id,
        note: 'Follow up on proposal',
      },
    ],
  })

  console.log('✅ Follow-ups: 6 created (3 done, 3 pending)')

  // ── 11. Activity Logs (8) ─────────────────────────────────────────────────

  await prisma.activityLog.createMany({
    data: [
      {
        action: 'lead_created',
        description: 'New lead John Smith from TechCorp Inc added to pipeline',
        userId: sam.id, workspaceId: workspace.id, leadId: lead1.id,
        createdAt: daysAgo(10),
      },
      {
        action: 'email_sent',
        description: 'Outreach email sent to emily@cloudbase.io for Q1 SaaS Outreach campaign',
        userId: admin.id, workspaceId: workspace.id, leadId: lead2.id,
        createdAt: daysAgo(7),
      },
      {
        action: 'lead_stage_updated',
        description: 'Lead Sarah Miller moved to CONTACTED stage',
        userId: jordan.id, workspaceId: workspace.id, leadId: lead4.id,
        createdAt: daysAgo(6),
      },
      {
        action: 'campaign_started',
        description: 'Campaign "Q1 SaaS Outreach" activated — 80 emails/day limit',
        userId: admin.id, workspaceId: workspace.id,
        createdAt: daysAgo(8),
      },
      {
        action: 'follow_up_completed',
        description: 'Follow-up with David Park from NextScale marked complete',
        userId: sam.id, workspaceId: workspace.id, leadId: lead7.id,
        createdAt: daysAgo(2),
      },
      {
        action: 'lead_replied',
        description: 'Rachel Kim from BuildPro replied to outreach email',
        userId: jordan.id, workspaceId: workspace.id, leadId: lead6.id,
        createdAt: daysAgo(3),
      },
      {
        action: 'email_opened',
        description: 'Emily Chen from CloudBase opened initial outreach email',
        userId: sam.id, workspaceId: workspace.id, leadId: lead2.id,
        createdAt: daysAgo(2),
      },
      {
        action: 'campaign_paused',
        description: 'Campaign "Enterprise Follow-Up" kept in DRAFT pending review',
        userId: admin.id, workspaceId: workspace.id,
        createdAt: daysAgo(1),
      },
    ],
  })

  console.log('✅ Activity logs: 8 created')

  console.log('\n🎉 Seed complete!')
  console.log(`   Workspace ID : ${workspace.id}`)
  console.log(`   Admin ID     : ${admin.id}`)
  console.log(`   Sam ID       : ${sam.id}`)
  console.log(`   Jordan ID    : ${jordan.id}`)
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
