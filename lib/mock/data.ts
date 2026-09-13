import type { BrandSummary } from '@/lib/client/brands'
/**
 * Deterministic demo data for mock mode.
 *
 * Everything here is fabricated. Addresses use example.com / example.invalid
 * (RFC 2606 reserved), ids are readable fakes, and no field ever holds a
 * password, hash, API key, JWT or refresh token — the mock auth layer tracks
 * only which demo user is "signed in".
 *
 * Types are imported with `import type` so this module never pulls the client
 * API layer in at runtime (which would create an import cycle).
 */
import type { Lead } from '@/lib/client/leads'
import type { Campaign } from '@/lib/client/campaigns'
import type { Template } from '@/lib/client/templates'
import type { SenderAccount } from '@/lib/client/senderAccounts'
import type { FollowUp } from '@/lib/client/followups'
import type { EmailLog } from '@/lib/client/emails'
import type { WorkspaceInfo, WorkspaceMember } from '@/lib/client/workspace'
import type {
  ImportRow,
  ImportSummary,
  ReplySource,
  AppNotification,
  AutomationBatch,
  BatchRecipient,
} from '@/lib/workflow/types'
import { DEFAULT_WORKSPACE_TIMEZONE } from '@/lib/workflow/clock'
import {
  buildBatchRecipients,
  buildBatches,
  buildNotifications,
  buildSenderCounters,
  type SenderDailyCounter,
} from './workflowData'

export type MockRole = 'ADMIN' | 'USER'

export interface MockUser extends WorkspaceMember {
  role: MockRole
  emailVerified: boolean
  /** Sender this member sends from. Null blocks batch approval. */
  defaultSenderAccountId: string | null
}

export interface MockCampaignLead {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  campaignId: string
  leadId: string
  status: string
  sentAt: string | null
}

export interface MockLeadReply {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  leadId: string
  fromEmail: string
  subject: string | null
  bodyText: string
  receivedAt: string
  createdAt: string
  /** Exact email this replies to — replies are never matched by address. */
  emailLogId: string
  providerMessageId: string
  /** PROVIDER = matched inbound mail; MANUAL = logged by a person. */
  source: ReplySource
  /** Who recorded a MANUAL reply. Null for provider-matched mail. */
  recordedByUserId: string | null
  recordedByName: string | null
  /** Cleared when a *new* reply arrives, so it needs attention again. */
  handled: boolean
}

export interface MockActivityEntry {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  action: string
  description: string
  createdAt: string
  userId: string
  user: { name: string }
}

export interface MockDb {
  brands: BrandSummary[]
  brandMemberships: Array<{ brandId: string; userId: string; workspaceId: string }>
  workspace: WorkspaceInfo
  users: MockUser[]
  leads: Lead[]
  campaigns: Campaign[]
  campaignLeads: MockCampaignLead[]
  templates: Template[]
  senderAccounts: SenderAccount[]
  followUps: FollowUp[]
  emails: EmailLog[]
  replies: MockLeadReply[]
  activity: MockActivityEntry[]
  batches: AutomationBatch[]
  batchRecipients: BatchRecipient[]
  notifications: AppNotification[]
  senderCounters: SenderDailyCounter[]
  importPreviews: MockImportPreview[]
}

/** A server-validated preview awaiting confirmation, mirroring the real table. */
export interface MockImportPreview {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  createdById: string
  targetOwnerId: string
  fileName: string
  worksheetName: string
  rows: ImportRow[]
  summary: ImportSummary
  confirmedAt: string | null
  importedCount: number
  expiresAt: string
}

export const WORKSPACE_ID = 'ws_demo_0001'
export const ADMIN_ID = 'usr_admin_0001'
export const USER_ID = 'usr_user_0001'
export const SECOND_USER_ID = 'usr_user_0002'

/**
 * A second workspace with its own admin and lead.
 *
 * Present so cross-workspace isolation can actually be exercised: nothing from
 * this tenant may ever surface for a user of the primary workspace, not even
 * for an admin.
 */
export const OTHER_WORKSPACE_ID = 'ws_demo_0002'
export const OTHER_ADMIN_ID = 'usr_other_admin_0001'
export const OTHER_ADMIN_EMAIL = 'bea.other@example.com'

export const DEMO_ADMIN_EMAIL = 'ada.admin@example.com'
export const DEMO_USER_EMAIL = 'uma.user@example.com'

const DAY_MS = 24 * 60 * 60 * 1000

/** Fixed at module load so a session's data stays stable while it runs. */
const BASE_TIME = Date.now()

function daysAgo(days: number, hourOffset = 0): string {
  return new Date(BASE_TIME - days * DAY_MS + hourOffset * 3_600_000).toISOString()
}

function daysAhead(days: number, hourOffset = 0): string {
  return new Date(BASE_TIME + days * DAY_MS + hourOffset * 3_600_000).toISOString()
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

/** Compact lead seed table — expanded into full Lead records below. */
const LEAD_SEED: Array<{
  first: string
  last: string
  company: string
  stage: string
  country: string
  owner: 'admin' | 'user' | 'second'
}> = [
  { first: 'Nadia',  last: 'Okafor',    company: 'Brightline Labs',   stage: 'NEW',       country: 'Nigeria',        owner: 'user' },
  { first: 'Tomas',  last: 'Lindqvist', company: 'Nordvind AB',       stage: 'NEW',       country: 'Sweden',         owner: 'user' },
  { first: 'Priya',  last: 'Raman',     company: 'Kettle & Co',       stage: 'NEW',       country: 'India',          owner: 'admin' },
  { first: 'Marcus', last: 'Delgado',   company: 'Harbor Analytics',  stage: 'NEW',       country: 'Spain',          owner: 'user' },
  { first: 'Yuki',   last: 'Tanabe',    company: 'Aozora Digital',    stage: 'NEW',       country: 'Japan',          owner: 'second' },
  { first: 'Chloe',  last: 'Barrett',   company: 'Fernwood Studio',   stage: 'NEW',       country: 'Australia',      owner: 'user' },
  { first: 'Idris',  last: 'Haddad',    company: 'Cedar Freight',     stage: 'NEW',       country: 'Jordan',         owner: 'admin' },
  { first: 'Elena',  last: 'Petrova',   company: 'Volta Robotics',    stage: 'NEW',       country: 'Bulgaria',       owner: 'user' },
  { first: 'Samuel', last: 'Boateng',   company: 'Accra Mobility',    stage: 'CONTACTED', country: 'Ghana',          owner: 'user' },
  { first: 'Fiona',  last: 'Gallagher', company: 'Liffey Software',   stage: 'CONTACTED', country: 'Ireland',        owner: 'admin' },
  { first: 'Hugo',   last: 'Moreau',    company: 'Atelier Verre',     stage: 'CONTACTED', country: 'France',         owner: 'user' },
  { first: 'Anika',  last: 'Sorensen',  company: 'Fjord Logistics',   stage: 'CONTACTED', country: 'Denmark',        owner: 'second' },
  { first: 'Rafael', last: 'Castilho',  company: 'Praia Ventures',    stage: 'CONTACTED', country: 'Brazil',         owner: 'user' },
  { first: 'Mei',    last: 'Zhang',     company: 'Lantern Retail',    stage: 'CONTACTED', country: 'Singapore',      owner: 'admin' },
  { first: 'Owen',   last: 'Pritchard', company: 'Slate Roofing',     stage: 'CONTACTED', country: 'United Kingdom', owner: 'user' },
  { first: 'Leila',  last: 'Mansouri',  company: 'Zenith Care',       stage: 'REPLIED',   country: 'Morocco',        owner: 'user' },
  { first: 'Jonas',  last: 'Weber',     company: 'Bauhaus Metrics',   stage: 'REPLIED',   country: 'Germany',        owner: 'admin' },
  { first: 'Sofia',  last: 'Rossi',     company: 'Verde Foods',       stage: 'REPLIED',   country: 'Italy',          owner: 'user' },
  { first: 'Daniel', last: 'Okonkwo',   company: 'Riverbank Fintech', stage: 'REPLIED',   country: 'Nigeria',        owner: 'second' },
  { first: 'Hannah', last: 'Vogel',     company: 'Alpine Tooling',    stage: 'REPLIED',   country: 'Austria',        owner: 'user' },
  { first: 'Ines',   last: 'Ferreira',  company: 'Douro Textiles',    stage: 'MEETING',   country: 'Portugal',       owner: 'user' },
  { first: 'Arthur', last: 'Nakamura',  company: 'Kestrel Aviation',  stage: 'MEETING',   country: 'Canada',         owner: 'admin' },
  { first: 'Zara',   last: 'Iqbal',     company: 'Meridian Health',   stage: 'MEETING',   country: 'Pakistan',       owner: 'user' },
  { first: 'Lucas',  last: 'Meyer',     company: 'Copper Bay Media',  stage: 'MEETING',   country: 'South Africa',   owner: 'second' },
  { first: 'Greta',  last: 'Halonen',   company: 'Aurora Grid',       stage: 'CLOSED',    country: 'Finland',        owner: 'user' },
  { first: 'Victor', last: 'Almeida',   company: 'Solano Energy',     stage: 'CLOSED',    country: 'Portugal',       owner: 'admin' },
]

const OWNER_IDS: Record<'admin' | 'user' | 'second', string> = {
  admin: ADMIN_ID,
  user: USER_ID,
  second: SECOND_USER_ID,
}

/** Leads that show up on the Replies screen as needing attention. */
const UNHANDLED_REPLY_INDEXES = new Set([15, 17, 19])
/** A reply that has already been dealt with, so the screen has both states. */
const HANDLED_REPLY_INDEXES = new Set([16, 18])
const UNSUBSCRIBED_INDEXES = new Set([6, 24])

function buildLeads(): Lead[] {
  return LEAD_SEED.map((seed, i) => {
    const domain = `${slugify(seed.company)}.example.com`
    const replied = UNHANDLED_REPLY_INDEXES.has(i) || HANDLED_REPLY_INDEXES.has(i)
    return {
      id: `lead_${String(i + 1).padStart(4, '0')}`,
      firstName: seed.first,
      lastName: seed.last,
      email: `${seed.first.toLowerCase()}.${seed.last.toLowerCase()}@${domain}`,
      company: seed.company,
      phone: `+1-555-01${String(10 + i).padStart(2, '0')}`,
      linkedinUrl: `https://www.example.com/in/${slugify(`${seed.first}-${seed.last}`)}`,
      notes: i % 4 === 0 ? 'Met at the Q3 trade show. Prefers a short intro call.' : null,
      stage: seed.stage,
      unsubscribed: UNSUBSCRIBED_INDEXES.has(i),
      emailStatus: seed.stage === 'NEW' ? undefined : 'SENT',
      repliedAt: replied ? daysAgo(i % 5, -3) : null,
      replyHandled: HANDLED_REPLY_INDEXES.has(i),
      country: seed.country,
      subscribers: 1200 + i * 137,
      channelUrl: `https://www.example.com/channel/${slugify(seed.company)}`,
      ownerId: OWNER_IDS[seed.owner],
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(60 - i),
      updatedAt: daysAgo(Math.max(0, 20 - (i % 20))),
    }
  })
}

function buildUsers(): MockUser[] {
  return [
    {
      id: ADMIN_ID,
      name: 'Ada Admin',
      email: DEMO_ADMIN_EMAIL,
      role: 'ADMIN',
      emailVerified: true,
      defaultSenderAccountId: 'snd_0001',
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(120),
      updatedAt: daysAgo(4),
    },
    {
      id: USER_ID,
      name: 'Uma User',
      email: DEMO_USER_EMAIL,
      role: 'USER',
      emailVerified: true,
      defaultSenderAccountId: 'snd_0002',
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(90),
      updatedAt: daysAgo(2),
    },
    {
      id: OTHER_ADMIN_ID,
      name: 'Bea Other',
      email: OTHER_ADMIN_EMAIL,
      role: 'ADMIN',
      emailVerified: true,
      defaultSenderAccountId: null,
      workspaceId: OTHER_WORKSPACE_ID,
      createdAt: daysAgo(200),
      updatedAt: daysAgo(10),
    },
    {
      id: SECOND_USER_ID,
      name: 'Owen Ops',
      email: 'owen.ops@example.com',
      role: 'USER',
      emailVerified: false,
      // No sender assigned: exercises the blocked-approval path.
      defaultSenderAccountId: null,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(31),
      updatedAt: daysAgo(1),
    },
  ]
}

function buildSenderAccounts(): SenderAccount[] {
  return [
    {
      id: 'snd_0001',
      email: 'outreach@example.com',
      name: 'Primary Outreach',
      dailyLimit: 120,
      dailySent: 48,
      isActive: true,
      warmupStatus: 'WARM',
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(110),
      updatedAt: daysAgo(1),
    },
    {
      id: 'snd_0002',
      email: 'hello@example.com',
      name: 'Founder Inbox',
      dailyLimit: 60,
      dailySent: 12,
      isActive: true,
      warmupStatus: 'WARMING',
      ownerId: USER_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(40),
      updatedAt: daysAgo(1),
    },
    {
      id: 'snd_0003',
      email: 'partnerships@example.com',
      name: 'Partnerships',
      dailyLimit: 40,
      dailySent: 0,
      isActive: false,
      warmupStatus: 'COLD',
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(9),
      updatedAt: daysAgo(9),
    },
  ]
}

function buildTemplates(): Template[] {
  return [
    {
      id: 'tpl_0001',
      name: 'Cold intro — short',
      subject: 'Quick question about {{company}}',
      body:
        'Hi {{firstName}},\n\nI noticed {{company}} is scaling its outreach. ' +
        'We help teams book more meetings without adding headcount.\n\n' +
        'Worth a short call next week?\n\nBest,\nAda',
      variables: ['firstName', 'company'],
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(75),
      updatedAt: daysAgo(12),
    },
    {
      id: 'tpl_0002',
      name: 'Follow-up — no reply',
      subject: 'Following up, {{firstName}}',
      body:
        'Hi {{firstName}},\n\nBumping this in case it slipped past. ' +
        'Happy to send a two-minute overview instead of a call.\n\nBest,\nAda',
      variables: ['firstName'],
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(70),
      updatedAt: daysAgo(10),
    },
    {
      id: 'tpl_0003',
      name: 'Meeting confirmation',
      subject: 'Confirming our call — {{company}}',
      body:
        'Hi {{firstName}},\n\nConfirming our call. I have sent an invite ' +
        'with the dial-in details.\n\nSpeak soon,\nUma',
      variables: ['firstName', 'company'],
      ownerId: USER_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(33),
      updatedAt: daysAgo(6),
    },
    {
      id: 'tpl_0004',
      name: 'Re-engagement — dormant',
      subject: 'Still worth a look, {{firstName}}?',
      body:
        'Hi {{firstName}},\n\nWe shipped a few things since we last spoke that ' +
        'are relevant to {{company}}. Want the short version?\n\nBest,\nUma',
      variables: ['firstName', 'company'],
      ownerId: USER_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(20),
      updatedAt: daysAgo(3),
    },
  ]
}

function buildCampaigns(): Campaign[] {
  return [
    {
      id: 'cmp_0001',
      name: 'Q3 SaaS founders',
      subject: 'Quick question about {{company}}',
      body: 'Hi {{firstName}},\n\nShort note about outreach at {{company}}.\n\nBest,\nAda',
      fromEmail: 'outreach@example.com',
      status: 'ACTIVE',
      dailyLimit: 50,
      followUpDays: 3,
      senderAccountId: 'snd_0001',
      templateId: 'tpl_0001',
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(45),
      updatedAt: daysAgo(2),
    },
    {
      id: 'cmp_0002',
      name: 'Agency partnerships',
      subject: 'Partnering with {{company}}',
      body: 'Hi {{firstName}},\n\nWe are opening a partner programme.\n\nBest,\nUma',
      fromEmail: 'hello@example.com',
      status: 'PAUSED',
      dailyLimit: 25,
      followUpDays: 5,
      senderAccountId: 'snd_0002',
      templateId: 'tpl_0002',
      ownerId: USER_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(30),
      updatedAt: daysAgo(5),
    },
    {
      id: 'cmp_0003',
      name: 'Dormant lead revival',
      subject: 'Still worth a look, {{firstName}}?',
      body: 'Hi {{firstName}},\n\nWe shipped a few things.\n\nBest,\nUma',
      fromEmail: 'hello@example.com',
      status: 'DRAFT',
      dailyLimit: 30,
      followUpDays: 7,
      senderAccountId: 'snd_0002',
      templateId: 'tpl_0004',
      ownerId: USER_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(8),
      updatedAt: daysAgo(8),
    },
    {
      id: 'cmp_0004',
      name: 'Spring pilot programme',
      subject: 'Pilot slots for {{company}}',
      body: 'Hi {{firstName}},\n\nWe have two pilot slots left.\n\nBest,\nAda',
      fromEmail: 'outreach@example.com',
      status: 'COMPLETED',
      dailyLimit: 40,
      followUpDays: 4,
      senderAccountId: 'snd_0001',
      templateId: 'tpl_0003',
      ownerId: ADMIN_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: daysAgo(150),
      updatedAt: daysAgo(95),
    },
  ]
}

function buildCampaignLeads(leads: Lead[]): MockCampaignLead[] {
  const statuses = ['SENT', 'PENDING', 'REPLIED', 'BOUNCED', 'FAILED', 'UNSUBSCRIBED']
  const rows: MockCampaignLead[] = []
  leads.slice(0, 18).forEach((lead, i) => {
    const campaignId = i % 3 === 0 ? 'cmp_0001' : i % 3 === 1 ? 'cmp_0002' : 'cmp_0004'
    const status = statuses[i % statuses.length] as string
    rows.push({
      id: `cl_${String(i + 1).padStart(4, '0')}`,
      campaignId,
      leadId: lead.id,
      status,
      sentAt: status === 'PENDING' ? null : daysAgo(14 - (i % 14)),
    })
  })
  return rows
}

function buildEmails(leads: Lead[]): EmailLog[] {
  const statuses = ['SENT', 'OPENED', 'REPLIED', 'CLICKED', 'BOUNCED', 'FAILED', 'SCHEDULED']
  return leads.slice(0, 22).map((lead, i) => {
    const status = statuses[i % statuses.length] as string
    // Attribution follows the lead owner, so a user's email history is
    // exactly the mail sent for their own leads.
    const senderName =
      lead.ownerId === ADMIN_ID ? 'Ada Admin'
      : lead.ownerId === USER_ID ? 'Uma User'
      : 'Owen Ops'
    const emailId = `eml_${String(i + 1).padStart(4, '0')}`
    return {
      id: emailId,
      to: lead.email,
      subject: `Quick question about ${lead.company}`,
      body: `Hi ${lead.firstName},\n\nShort note about outreach at ${lead.company}.\n\nBest,\n${senderName}`,
      status,
      leadId: lead.id,
      campaignId: i % 3 === 0 ? 'cmp_0001' : i % 3 === 1 ? 'cmp_0002' : 'cmp_0004',
      senderAccountId: lead.ownerId === ADMIN_ID ? 'snd_0001' : 'snd_0002',
      sentById: lead.ownerId,
      ownerId: lead.ownerId,
      providerMessageId: `mock-${emailId}@example.invalid`,
      sentBy: { name: senderName },
      openedAt: ['OPENED', 'REPLIED', 'CLICKED'].includes(status) ? daysAgo(i % 9, 2) : undefined,
      repliedAt: status === 'REPLIED' ? daysAgo(i % 9, 5) : undefined,
      bouncedAt: status === 'BOUNCED' ? daysAgo(i % 9, 1) : undefined,
      createdAt: daysAgo(i % 12),
    }
  })
}

function buildFollowUps(leads: Lead[]): FollowUp[] {
  const picks = [1, 4, 9, 12, 16, 21]
  return picks.map((leadIndex, i) => {
    const lead = leads[leadIndex] as Lead
    const overdue = i < 2
    const done = i === 5
    return {
      id: `fup_${String(i + 1).padStart(4, '0')}`,
      scheduledAt: overdue ? daysAgo(i + 1) : daysAhead(i - 1),
      note: done ? 'Sent the pricing one-pager.' : 'Check whether they reviewed the proposal.',
      done,
      completedAt: done ? daysAgo(1) : null,
      leadId: lead.id,
      userId: i % 2 === 0 ? USER_ID : ADMIN_ID,
      lead: {
        firstName: lead.firstName,
        lastName: lead.lastName,
        company: lead.company,
      },
    }
  })
}

function buildReplies(leads: Lead[]): MockLeadReply[] {
  const indexes = [...UNHANDLED_REPLY_INDEXES, ...HANDLED_REPLY_INDEXES]
  const bodies = [
    'Thanks for reaching out — this is interesting. Can you send pricing?',
    'We are mid-way through a migration. Ping me again after the new quarter.',
    'Happy to talk. Does Thursday morning work for a 20 minute call?',
    'Not the right fit for us at the moment, but keep us on the list.',
    'Forwarding this to our head of growth, she owns this area.',
  ]
  return indexes.map((leadIndex, i) => {
    const lead = leads[leadIndex] as Lead
    // Bind each reply to the seeded email for the same lead, so routing
    // depends on the message id rather than the sender's address.
    const emailLogId = `eml_${String(leadIndex + 1).padStart(4, '0')}`
    return {
      id: `rpl_${String(i + 1).padStart(4, '0')}`,
      leadId: lead.id,
      fromEmail: lead.email,
      subject: `Re: Quick question about ${lead.company}`,
      bodyText: bodies[i % bodies.length] as string,
      receivedAt: daysAgo(i, -2),
      createdAt: daysAgo(i, -2),
      emailLogId,
      providerMessageId: `mock-${emailLogId}@example.invalid`,
      source: 'PROVIDER' as ReplySource,
      recordedByUserId: null,
      recordedByName: null,
      handled: HANDLED_REPLY_INDEXES.has(leadIndex),
    }
  })
}

function buildActivity(): MockActivityEntry[] {
  const rows: Array<[string, string, string]> = [
    ['LEAD_CREATED', 'Added lead Nadia Okafor (Brightline Labs)', USER_ID],
    ['EMAIL_SENT', 'Sent "Quick question about Kettle & Co" to Priya Raman', ADMIN_ID],
    ['CAMPAIGN_CREATED', 'Created campaign "Dormant lead revival"', USER_ID],
    ['LEAD_REPLIED', 'Leila Mansouri replied to "Zenith Care" outreach', USER_ID],
    ['TEMPLATE_UPDATED', 'Updated template "Follow-up — no reply"', ADMIN_ID],
    ['SENDER_VERIFIED', 'Verified sender account outreach@example.com', ADMIN_ID],
    ['FOLLOWUP_COMPLETED', 'Completed follow-up for Ines Ferreira', USER_ID],
    ['CAMPAIGN_STATUS', 'Paused campaign "Agency partnerships"', USER_ID],
    ['LEAD_UNSUBSCRIBED', 'Idris Haddad unsubscribed', SECOND_USER_ID],
    ['MEMBER_INVITED', 'Invited owen.ops@example.com as USER', ADMIN_ID],
    ['LEAD_STAGE_CHANGED', 'Moved Zara Iqbal to MEETING', USER_ID],
    ['EMAIL_BOUNCED', 'Email to Anika Sorensen bounced', ADMIN_ID],
  ]
  const names: Record<string, string> = {
    [ADMIN_ID]: 'Ada Admin',
    [USER_ID]: 'Uma User',
    [SECOND_USER_ID]: 'Owen Ops',
  }
  return rows.map(([action, description, userId], i) => ({
    id: `act_${String(i + 1).padStart(4, '0')}`,
    action,
    description,
    createdAt: daysAgo(i, -(i % 12)),
    userId,
    user: { name: names[userId] ?? 'Unknown' },
  }))
}

/**
 * One lead belonging to the second workspace.
 *
 * Deliberately reuses an address that exists in the primary workspace, so a
 * leak across tenants would be visible rather than subtle.
 */
function buildOtherWorkspaceLead(): Lead {
  const now = daysAgo(30)
  return {
    id: 'lead_other_0001',
    firstName: 'Nadia',
    lastName: 'Okafor',
    email: 'nadia.okafor@brightline-labs.example.com',
    company: 'Brightline Labs',
    phone: null,
    linkedinUrl: null,
    notes: null,
    stage: 'NEW',
    unsubscribed: false,
    repliedAt: null,
    replyHandled: false,
    country: 'Nigeria',
    subscribers: null,
    channelUrl: null,
    ownerId: OTHER_ADMIN_ID,
    workspaceId: OTHER_WORKSPACE_ID,
    createdAt: now,
    updatedAt: now,
  }
}

/** Builds a complete, self-consistent demo dataset. */
export function createSeedData(): MockDb {
  const leads = [...buildLeads(), buildOtherWorkspaceLead()]
  const workflowCtx = {
    workspaceId: WORKSPACE_ID,
    adminId: ADMIN_ID,
    userId: USER_ID,
    secondUserId: SECOND_USER_ID,
    leads,
    daysAgo,
    daysAhead,
  }
  const db: MockDb = {
    brands: [
      { id: 'brand_tetragenuis', workspaceId: WORKSPACE_ID, name: 'Tetragenuis', slug: 'tetragenuis', status: 'ACTIVE' },
      { id: 'brand_pentium', workspaceId: WORKSPACE_ID, name: 'Pentium Solution', slug: 'pentium-solution', status: 'ACTIVE' },
      { id: 'brand_tetrcpa', workspaceId: WORKSPACE_ID, name: 'TETRCPA', slug: 'tetrcpa', status: 'ACTIVE' },
      { id: 'brand_other', workspaceId: OTHER_WORKSPACE_ID, name: 'Other Workspace', slug: 'other', status: 'ACTIVE' },
    ],
    brandMemberships: [
      { workspaceId: WORKSPACE_ID, userId: USER_ID, brandId: 'brand_tetragenuis' },
      { workspaceId: WORKSPACE_ID, userId: SECOND_USER_ID, brandId: 'brand_pentium' },
      { workspaceId: WORKSPACE_ID, userId: SECOND_USER_ID, brandId: 'brand_tetrcpa' },
    ],
    workspace: {
      id: WORKSPACE_ID,
      name: 'Northwind Outreach',
      slug: 'northwind-outreach',
      plan: 'PRO',
      timezone: DEFAULT_WORKSPACE_TIMEZONE,
      emailProvider: 'auto',
      createdAt: daysAgo(120),
      updatedAt: daysAgo(4),
    },
    users: buildUsers(),
    leads,
    campaigns: buildCampaigns(),
    campaignLeads: buildCampaignLeads(leads),
    templates: buildTemplates(),
    senderAccounts: buildSenderAccounts(),
    followUps: buildFollowUps(leads),
    emails: buildEmails(leads),
    replies: buildReplies(leads),
    activity: buildActivity(),
    batches: buildBatches(workflowCtx),
    batchRecipients: buildBatchRecipients(workflowCtx),
    notifications: buildNotifications(workflowCtx),
    senderCounters: buildSenderCounters(workflowCtx),
    importPreviews: [],
  }

  const ownerBrand = (owner?: string) => owner === OTHER_ADMIN_ID ? 'brand_other' : owner === SECOND_USER_ID ? 'brand_pentium' : 'brand_tetragenuis'
  for (const row of [...db.leads, ...db.templates, ...db.senderAccounts, ...db.campaigns]) row.brandId = ownerBrand(row.ownerId)
  for (const row of db.batches) row.brandId = ownerBrand(row.ownerId)
  for (const row of [...db.emails, ...db.followUps, ...db.replies, ...db.campaignLeads]) row.brandId = db.leads.find(lead => lead.id === row.leadId)?.brandId
  for (const row of db.batchRecipients) row.brandId = db.batches.find(batch => batch.id === row.batchId)?.brandId
  for (const row of db.notifications) row.brandId = ownerBrand(row.userId)
  for (const row of db.activity) row.brandId = ownerBrand(row.userId)
  for (const user of db.users) user.brandIds = db.brandMemberships.filter(m => m.userId === user.id).map(m => m.brandId)
  // Complete business identities without changing any default sender selection.
  const prototypeLead = db.leads.find(lead => lead.ownerId === SECOND_USER_ID)
  const prototypeSender = db.senderAccounts[0]
  const prototypeTemplate = db.templates[0]
  const prototypeCampaign = db.campaigns[0]
  if (prototypeLead && prototypeSender && prototypeTemplate && prototypeCampaign) {
    for (const brandId of ['brand_pentium', 'brand_tetrcpa']) {
      const sender = { ...prototypeSender, id: `${brandId}_sender`, ownerId: SECOND_USER_ID, brandId,
        email: `outreach@${brandId.replace('brand_', '')}.example`, dailySent: 0 }
      const template = { ...prototypeTemplate, id: `${brandId}_template`, ownerId: SECOND_USER_ID, brandId, name: `${brandId} introduction` }
      const campaign = { ...prototypeCampaign, id: `${brandId}_campaign`, ownerId: SECOND_USER_ID, brandId,
        name: `${brandId} introduction`, senderAccountId: sender.id, templateId: template.id, status: 'DRAFT' as const,
        sent: 0, opened: 0, replied: 0, bounced: 0, approvedAt: null, approvedSnapshot: null, approvedById: null }
      db.senderAccounts.push(sender)
      db.templates.push(template)
      db.campaigns.push(campaign)
    }
    const lead = { ...prototypeLead, id: 'lead_tetrcpa', brandId: 'brand_tetrcpa', repliedAt: daysAgo(1), stage: 'REPLIED' as const, replyHandled: false }
    db.leads.push(lead)
    const original = db.emails[0]
    if (original) {
      // A one-off manual send: no campaign and no batch produced it, so both
      // pointers are absent rather than null. `EmailLog` models them as
      // optional strings, and a null would be a third state nothing reads.
      const email = { ...original, id: 'email_tetrcpa', brandId: lead.brandId, leadId: lead.id,
        ownerId: SECOND_USER_ID, sentById: SECOND_USER_ID, to: lead.email,
        campaignId: undefined, batchId: undefined,
        senderAccountId: 'brand_tetrcpa_sender', status: 'REPLIED' as const }
      db.emails.push(email)
      const reply = db.replies[0]
      if (reply) db.replies.push({ ...reply, id: 'reply_tetrcpa', brandId: lead.brandId, leadId: lead.id,
        emailLogId: email.id, providerMessageId: 'mock-tetrcpa-reply', fromEmail: lead.email })
    }
    const notice = db.notifications.find(n => n.userId === SECOND_USER_ID)
    if (notice) db.notifications.push({ ...notice, id: 'notification_tetrcpa', brandId: lead.brandId,
      title: 'TETRCPA reply', href: `/leads/${lead.id}`, dedupeKey: 'mock-tetrcpa-notice' })
  }
  return db
}
