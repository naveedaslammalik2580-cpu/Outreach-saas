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
  phone?: string
  linkedinUrl?: string
  notes?: string
  stage?: Stage
  country?: string
  subscribers?: number | null
  channelUrl?: string
}

export type CreateCampaignInput = {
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
  email: string
  name: string
  dailyLimit?: number
  ownerId: string
  workspaceId: string
}

export type UpdateSenderAccountInput = {
  name?: string
  dailyLimit?: number
  isActive?: boolean
  warmupStatus?: WarmupStatus
}

export type CreateTemplateInput = {
  name: string
  subject: string
  body: string
  variables: string[]
  ownerId: string
  workspaceId: string
}

export type UpdateTemplateInput = {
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
