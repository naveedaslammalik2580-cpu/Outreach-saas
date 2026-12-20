import { z } from 'zod'
import { Stage, CampaignStatus, WarmupStatus } from '@/lib/db/types'
import { sanitiseString, stripHtml } from '@/lib/security/sanitiser'
import { splitLeadName } from '@/lib/names/leadName'
import { templateNameFromSubject } from '@/lib/names/templateName'
import { templateSignatureModeSchema, validTemplateSignature, templateSignatureError } from '@/lib/templates/signature'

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

/** An optional free-text field: sanitised and trimmed, '' when absent. */
const optionalText = (max = 200) =>
  z
    .string()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? sanitiseString(v).trim() : ''))

/**
 * Only `email` (and the brand) is required to create a lead.
 *
 * The name arrives either as one `name` field — what the form sends — or as the
 * legacy `firstName` / `lastName` pair. `name` wins when present and is split
 * into the two stored columns; a lead with no name is stored with empty strings.
 * `company` and `phone` are optional. `name` never reaches the database layer.
 */
export const createLeadSchema = z
  .object({
    /**
     * Required. Every operational record belongs to exactly one brand, and there
     * is no default: the API refuses rather than guessing a business identity.
     * Access to the named brand is checked in the handler before anything is
     * written — a valid id here is a request, not permission.
     */
    brandId: z.string().min(1, 'Select a brand.'),
    name: optionalText(),
    firstName: optionalText(),
    lastName: optionalText(),
    email: z.string().trim().email('Enter a valid email address'),
    company: optionalText(),
    phone: z.string().max(50).optional().nullable().transform((v) => (v?.trim() ? v.trim() : undefined)),
    linkedinUrl: z.string().url().optional(),
    notes: sanitisedText(),
    stage: z.nativeEnum(Stage).optional(),
    country: z.string().optional(),
    subscribers: z.number().int().nonnegative().nullable().optional(),
    channelUrl: z.string().optional(),
  })
  .transform(({ name, ...rest }) => ({
    ...rest,
    ...(name ? splitLeadName(name) : {}),
  }))

export const updateLeadSchema = z
  .object({
    brandId: z.never().optional(),
    // Present (even as '') means "set the name"; absent means "leave it alone".
    name: z.string().max(200).optional().nullable(),
    firstName: optionalText().optional(),
    lastName: optionalText().optional(),
    email: z.string().trim().email('Enter a valid email address').optional(),
    company: z.string().max(200).optional().nullable().transform((v) => (v === undefined ? undefined : v ? sanitiseString(v).trim() : '')),
    phone: z.string().max(50).optional().nullable().transform((v) => (v === undefined ? undefined : v?.trim() ? v.trim() : null)),
    linkedinUrl: z.string().url().optional(),
    notes: sanitisedText(),
    stage: z.nativeEnum(Stage).optional(),
    country: z.string().optional(),
    subscribers: z.number().int().nonnegative().nullable().optional(),
    channelUrl: z.string().optional(),
  })
  .transform(({ name, firstName, lastName, ...rest }) => ({
    ...rest,
    ...(name !== undefined
      ? splitLeadName(name === null ? '' : sanitiseString(name))
      : {
          ...(firstName !== undefined ? { firstName } : {}),
          ...(lastName !== undefined ? { lastName } : {}),
        }),
  }))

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

/**
 * `subject` and `body` are required; `name` is optional and defaults to the
 * subject, so a template can be saved straight from what the email says.
 */
export const createTemplateSchema = z
  .object({
    /**
     * Required. Every operational record belongs to exactly one brand, and there
     * is no default: the API refuses rather than guessing a business identity.
     * Access to the named brand is checked in the handler before anything is
     * written — a valid id here is a request, not permission.
     */
    brandId: z.string().min(1, 'Select a brand.'),
    name: z.string().max(200).optional().nullable(),
    subject: z.string().trim().min(1, 'Subject is required').transform((v) => sanitiseString(v)),
    body: z
      .string()
      .trim()
      .min(1, 'Body is required')
      .transform((v) => sanitiseString(v)),
    variables: z.array(z.string()).default([]),
    signatureMode: templateSignatureModeSchema.default('NONE'),
    signatureId: z.string().uuid().nullable().default(null),
  })
  .refine(validTemplateSignature, { message: templateSignatureError, path: ['signatureId'] })
  .transform(({ name, ...rest }) => ({
    ...rest,
    name: name?.trim() ? sanitiseString(name.trim()) : templateNameFromSubject(rest.subject),
  }))

export const updateTemplateSchema = z
  .object({
    brandId: z.never().optional(),
    // Blank means "use the subject": the subject sent with this edit, or — when
    // the edit does not change the subject — the stored name is left as it is.
    name: z.string().max(200).optional().nullable(),
    subject: z.string().trim().min(1, 'Subject is required').transform((v) => sanitiseString(v)).optional(),
    body: z
      .string()
      .trim()
      .min(1, 'Body is required')
      .transform((v) => sanitiseString(v))
      .optional(),
    variables: z.array(z.string()).optional(),
    signatureMode: templateSignatureModeSchema.optional(),
    signatureId: z.string().uuid().nullable().optional(),
  })
  .refine(value => value.signatureMode === undefined && value.signatureId === undefined || validTemplateSignature(value), {
    message: templateSignatureError, path: ['signatureId'],
  })
  .transform(({ name, ...rest }) => {
    if (rest.signatureMode && rest.signatureMode !== 'SPECIFIC') rest.signatureId = null
    if (name?.trim()) return { ...rest, name: sanitiseString(name.trim()) }
    if (name !== undefined && rest.subject) return { ...rest, name: templateNameFromSubject(rest.subject) }
    return rest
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
  /**
   * Optional. A sender may go out as the bare address; an omitted or blank name
   * is stored as '' and `formatFromHeader` then leaves the display name off the
   * From header entirely.
   */
  name: optionalText(120),
  dailyLimit: z.number().int().positive().optional(),
  /**
   * The signature this sender overrides the brand default with. Null — the
   * default — means it follows the brand. The id is checked against the
   * sender's own brand in `lib/db/senderAccounts.ts`; a valid-looking uuid
   * here is a request, not permission.
   */
  signatureId: z.string().uuid('Select a signature from this brand.').nullable().optional(),
})

export const updateSenderAccountSchema = z.object({
  brandId: z.never().optional(),
  /**
   * Present — even as '' — means "set the display name", so an existing one can
   * be cleared and the sender goes out as the bare address. Absent leaves it
   * alone; `optionalText` would turn an untouched field into ''.
   */
  name: z.string().max(120).optional().transform((v) => (v === undefined ? undefined : sanitiseString(v).trim())),
  dailyLimit: z.number().int().positive().optional(),
  isActive: z.boolean().optional(),
  warmupStatus: z.nativeEnum(WarmupStatus).optional(),
  /** Null clears the override; absent leaves the current selection alone. */
  signatureId: z.string().uuid('Select a signature from this brand.').nullable().optional(),
})

export const emailProviderSchema = z.object({
  emailProvider: z.enum(['mailbox', 'auto', 'brevo', 'resend']),
})

export const updateWorkspaceSchema = z.object({
  name: sanitisedString().optional(),
  emailProvider: z.enum(['mailbox', 'auto', 'brevo', 'resend']).optional(),
  // IANA zone the workspace clock runs on (schedules, daily sender reset).
  timezone: z
    .string()
    .refine(
      (zone) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: zone })
          return true
        } catch {
          return false
        }
      },
      { message: 'Choose a valid timezone' },
    )
    .optional(),
})

export const updatePlanSchema = z.object({
  plan: z.enum(['FREE', 'PRO', 'ENTERPRISE']),
})

export const campaignStatusSchema = z.object({
  status: z.nativeEnum(CampaignStatus),
})
