export {
  Role,
  Plan,
  Stage,
  CampaignStatus,
  CampaignLeadStatus,
  EmailStatus,
  WarmupStatus,
} from '@prisma/client'

import type { Role, Stage, CampaignStatus, WarmupStatus } from '@prisma/client'
import type { TemplateSignatureConfig } from '@/lib/templates/signature'

export type CreateUserInput = {
  email: string
  passwordHash: string
  name: string
  role: Role
  workspaceId: string
}

export type UpdateUserInput = {
  name?: string
  email?: string
  role?: Role
}

export type CreateLeadInput = {
  /** Required. A lead belongs to exactly one brand and there is no default:
   *  guessing one would file a prospect under the wrong business identity. */
  brandId: string
  firstName: string
  lastName: string
  email: string
  company: string
  phone?: string
  linkedinUrl?: string
  notes?: string
  stage?: Stage
  country?: string
  subscribers?: number | null
  channelUrl?: string
  ownerId: string
  workspaceId: string
}

export type UpdateLeadInput = {
  firstName?: string
  lastName?: string
  email?: string
  company?: string
  /** `null` clears a stored number; absent leaves it unchanged. */
  phone?: string | null
  linkedinUrl?: string
  notes?: string
  stage?: Stage
  country?: string
  subscribers?: number | null
  channelUrl?: string
}

export type CreateCampaignInput = {
  /** Required, and fixed once the campaign has operational history. */
  brandId: string
  name: string
  subject: string
  body: string
  fromEmail: string
  dailyLimit?: number
  followUpDays?: number
  senderAccountId?: string
  templateId?: string
  ownerId: string
  workspaceId: string
}

export type UpdateCampaignInput = {
  name?: string
  subject?: string
  body?: string
  fromEmail?: string
  dailyLimit?: number
  followUpDays?: number
  status?: CampaignStatus
  senderAccountId?: string
  templateId?: string
}

export type CreateEmailLogInput = {
  /** The brand the message was sent as, frozen with the rest of the
   *  attribution at send time. */
  brandId: string
  to: string
  subject: string
  body: string
  leadId: string
  sentById: string
  campaignId?: string
  senderAccountId?: string
  scheduledAt?: Date
}

export type CreateFollowUpInput = {
  brandId: string
  scheduledAt: Date
  note?: string
  leadId: string
  userId: string
  sequenceId?: string
}

export type CreateSequenceInput = {
  campaignId: string
  stepNumber: number
  delayDays: number
  subject: string
  body: string
}

export type UpdateSequenceInput = {
  stepNumber?: number
  delayDays?: number
  subject?: string
  body?: string
}

export type CreateSenderAccountInput = {
  /** A sender speaks for one brand. Never inferred from the email domain. */
  brandId: string
  email: string
  name: string
  dailyLimit?: number
  ownerId: string
  workspaceId: string
  /**
   * Overrides the brand's default signature for this account. Null or absent
   * means "follow the brand default", which is the normal case.
   */
  signatureId?: string | null
}

export type UpdateSenderAccountInput = {
  name?: string
  dailyLimit?: number
  isActive?: boolean
  warmupStatus?: WarmupStatus
  /** Null clears the override and returns the account to the brand default. */
  signatureId?: string | null
}

export type CreateTemplateInput = Partial<TemplateSignatureConfig> & {
  brandId: string
  name: string
  subject: string
  body: string
  variables: string[]
  ownerId: string
  workspaceId: string
}

export type UpdateTemplateInput = Partial<TemplateSignatureConfig> & {
  name?: string
  subject?: string
  body?: string
  variables?: string[]
}

export type CreateActivityInput = {
  action: string
  description: string
  userId: string
  workspaceId: string
  leadId?: string
  /** Optional: workspace-level activity — a member added, the plan changed —
   *  belongs to no brand. */
  brandId?: string | null
}

export type UserMetrics = {
  totalLeads: number
  totalEmailsSent: number
  openRate: number
  replyRate: number
  clickRate: number
  leadsPerStage: Record<Stage, number>
  followUpsDue: number
  followUpsOverdue: number
}

export type AdminMetrics = {
  totalLeads: number
  totalUsers: number
  totalEmailsSent: number
  openRate: number
  replyRate: number
  clickRate: number
  bounceRate: number
  followUpsDue: number
  followUpsOverdue: number
  leadsPerStage: Record<Stage, number>
  topPerformer: {
    userId: string
    name: string
    emailCount: number
  } | null
  campaignStats: Array<{
    campaignId: string
    name: string
    sent: number
    opened: number
    replied: number
    bounced: number
  }>
  senderAccountStats: Array<{
    accountId: string
    email: string
    warmupStatus: WarmupStatus
    dailySent: number
    dailyLimit: number
  }>
}
