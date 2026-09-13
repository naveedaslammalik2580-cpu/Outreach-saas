import { z } from 'zod'
import { Stage, CampaignStatus, WarmupStatus } from '@/lib/db/types'
import { sanitiseString, stripHtml } from '@/lib/security/sanitiser'

export function sanitiseBody<T extends z.ZodTypeAny>(
  body: unknown,
  schema: T,
): z.SafeParseReturnType<z.input<T>, z.output<T>> {
  return schema.safeParse(body)
}

const sanitisedString = (min = 1) =>
  z
    .string()
    .min(min)
    .transform((v) => sanitiseString(v))

const sanitisedText = () =>
  z
    .string()
    .optional()
    .transform((v) => (v !== undefined ? stripHtml(sanitiseString(v)) : v))

export const createLeadSchema = z.object({
  /**
   * Required. Every operational record belongs to exactly one brand, and there
   * is no default: the API refuses rather than guessing a business identity.
   * Access to the named brand is checked in the handler before anything is
   * written — a valid id here is a request, not permission.
   */
  brandId: z.string().min(1, 'Select a brand.'),
  firstName: sanitisedString(),
  lastName: sanitisedString(),
  email: z.string().email(),
  company: sanitisedString(),
  phone: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  notes: sanitisedText(),
  stage: z.nativeEnum(Stage).optional(),
  country: z.string().optional(),
  subscribers: z.number().int().nonnegative().nullable().optional(),
  channelUrl: z.string().optional(),
})

export const updateLeadSchema = z.object({
  brandId: z.never().optional(),
  firstName: sanitisedString().optional(),
  lastName: sanitisedString().optional(),
  email: z.string().email().optional(),
  company: sanitisedString().optional(),
  phone: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  notes: sanitisedText(),
  stage: z.nativeEnum(Stage).optional(),
  country: z.string().optional(),
  subscribers: z.number().int().nonnegative().nullable().optional(),
  channelUrl: z.string().optional(),
})

export const createCampaignSchema = z.object({
  /**
   * Required. Every operational record belongs to exactly one brand, and there
   * is no default: the API refuses rather than guessing a business identity.
   * Access to the named brand is checked in the handler before anything is
   * written — a valid id here is a request, not permission.
   */
  brandId: z.string().min(1, 'Select a brand.'),
  name: sanitisedString(),
  subject: sanitisedString(),
  body: z
    .string()
    .min(1)
    .transform((v) => sanitiseString(v)),
  fromEmail: z.string().email(),
  dailyLimit: z.number().int().positive().optional(),
  followUpDays: z.number().int().positive().optional(),
  senderAccountId: z.string().optional(),
  templateId: z.string().optional(),
})

export const updateCampaignSchema = z.object({
  brandId: z.never().optional(),
  name: sanitisedString().optional(),
  subject: sanitisedString().optional(),
  body: z
    .string()
    .min(1)
    .transform((v) => sanitiseString(v))
    .optional(),
  fromEmail: z.string().email().optional(),
  dailyLimit: z.number().int().positive().optional(),
  followUpDays: z.number().int().positive().optional(),
  status: z.nativeEnum(CampaignStatus).optional(),
  senderAccountId: z.string().optional(),
  templateId: z.string().optional(),
})

export const createEmailLogSchema = z.object({
  to: z.string().email(),
  subject: sanitisedString(),
  body: z
    .string()
    .min(1)
    .transform((v) => sanitiseString(v)),
  leadId: z.string().min(1),
  campaignId: z.string().optional(),
  senderAccountId: z.string().optional(),
  scheduledAt: z.string().datetime().optional(),
})

export const createFollowUpSchema = z.object({
  scheduledAt: z.string().datetime(),
  note: sanitisedText(),
  leadId: z.string().min(1),
  sequenceId: z.string().optional(),
})

export const updateFollowUpSchema = z.object({
  scheduledAt: z.string().datetime().optional(),
  note: sanitisedText(),
})

export const createSequenceSchema = z.object({
  campaignId: z.string(),
  stepNumber: z.number().int().positive(),
  delayDays: z.number().int().positive(),
  subject: sanitisedString(),
  body: z.string().min(1).transform((v) => sanitiseString(v)),
})

export const updateSequenceSchema = z.object({
  stepNumber: z.number().int().positive().optional(),
  delayDays: z.number().int().positive().optional(),
  subject: sanitisedString().optional(),
  body: z.string().min(1).transform((v) => sanitiseString(v)).optional(),
})

export const createTemplateSchema = z.object({
  /**
   * Required. Every operational record belongs to exactly one brand, and there
   * is no default: the API refuses rather than guessing a business identity.
   * Access to the named brand is checked in the handler before anything is
   * written — a valid id here is a request, not permission.
   */
  brandId: z.string().min(1, 'Select a brand.'),
  name: sanitisedString(),
  subject: sanitisedString(),
  body: z
    .string()
    .min(1)
    .transform((v) => sanitiseString(v)),
  variables: z.array(z.string()).default([]),
})

export const updateTemplateSchema = z.object({
  brandId: z.never().optional(),
  name: sanitisedString().optional(),
  subject: sanitisedString().optional(),
  body: z
    .string()
    .min(1)
    .transform((v) => sanitiseString(v))
    .optional(),
  variables: z.array(z.string()).optional(),
})

export const createSenderAccountSchema = z.object({
  /**
   * Required. Every operational record belongs to exactly one brand, and there
   * is no default: the API refuses rather than guessing a business identity.
   * Access to the named brand is checked in the handler before anything is
   * written — a valid id here is a request, not permission.
   */
  brandId: z.string().min(1, 'Select a brand.'),
  email: z.string().email(),
  name: sanitisedString(),
  dailyLimit: z.number().int().positive().optional(),
})

export const updateSenderAccountSchema = z.object({
  brandId: z.never().optional(),
  name: sanitisedString().optional(),
  dailyLimit: z.number().int().positive().optional(),
  isActive: z.boolean().optional(),
  warmupStatus: z.nativeEnum(WarmupStatus).optional(),
})

export const emailProviderSchema = z.object({
  emailProvider: z.enum(['auto', 'brevo', 'resend']),
})

export const updateWorkspaceSchema = z.object({
  name: sanitisedString().optional(),
  emailProvider: z.enum(['auto', 'brevo', 'resend']).optional(),
})

export const updatePlanSchema = z.object({
  plan: z.enum(['FREE', 'PRO', 'ENTERPRISE']),
})

export const campaignStatusSchema = z.object({
  status: z.nativeEnum(CampaignStatus),
})
