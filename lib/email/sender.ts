import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import { getSenderAccountById } from '@/lib/db/senderAccounts'
import { renderTemplate, buildLeadVariables } from './renderer'
import { sendEmail as dispatchEmail } from './sendEmail'
import { normalizeProviderMessageId } from './messageId'
import type { Provider } from './sendEmail'

export type SendEmailOptions = {
  to: string
  senderAccountId: string
  subject: string
  body: string
  leadId: string
  sentById: string
  campaignId?: string
  scheduledAt?: Date
  variables?: Record<string, string>
}

export type SendEmailResult = {
  success: boolean
  emailLogId?: string
  error?: string
  messageId?: string
  provider?: Provider
}

export async function sendEmail(options: SendEmailOptions): Promise<SendEmailResult> {
  const { to, senderAccountId, subject, body, leadId, sentById, campaignId, variables = {} } =
    options

  const FREE_PROVIDER_DOMAINS = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com'])

  try {
    const senderAccount = await getSenderAccountById(senderAccountId)

    if (!senderAccount) {
      return { success: false, error: 'Sender account not found' }
    }

    if (!senderAccount.isActive) {
      return { success: false, error: 'Sender account is inactive' }
    }

    if (senderAccount.dailySent >= senderAccount.dailyLimit) {
      return { success: false, error: `Daily limit reached (${senderAccount.dailyLimit})` }
    }

    const senderDomain = senderAccount.email.split('@')[1]?.toLowerCase()
    if (senderDomain && FREE_PROVIDER_DOMAINS.has(senderDomain)) {
      console.warn(
        `[sender] FROM address "${senderAccount.email}" uses a free provider domain.` +
        ' SPF alignment will fail — use a domain you own. See docs/EMAIL_DELIVERABILITY.md.',
      )
    }

    const lead = await prisma.lead.findUnique({ where: { id: leadId } })

    if (!lead) {
      return { success: false, error: 'Lead not found' }
    }

    if (lead.unsubscribed) {
      return { success: false, error: 'Lead is unsubscribed' }
    }

    // Resolve workspace email provider preference
    const workspace = await prisma.workspace.findUnique({
      where: { id: senderAccount.workspaceId },
      select: { emailProvider: true },
    })
    const forceProvider = (workspace?.emailProvider ?? 'auto') as 'auto' | Provider

    const leadVars = buildLeadVariables(lead)
    const mergedVars = {
      ...leadVars,
      senderName: senderAccount.name,
      senderEmail: senderAccount.email,
      ...variables,
    }

    const renderedSubject = renderTemplate(subject, mergedVars)
    const renderedBody = renderTemplate(body, mergedVars)

    const unsubscribeToken = crypto.randomBytes(32).toString('hex')
    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
    const unsubscribeUrl = `${appUrl}/api/unsubscribe?token=${unsubscribeToken}`

    const textBody = `${renderedBody}\n\n---\nTo stop receiving these emails: ${unsubscribeUrl}`
    const htmlBody = `${renderedBody.replace(/\n/g, '<br>')}<br><br><hr style="border:none;border-top:1px solid #eee;margin:24px 0;"><p style="font-size:11px;color:#999;margin:0;">Don't want these emails? <a href="${unsubscribeUrl}" style="color:#999;">Unsubscribe</a></p>`

    const replyTo = process.env.INBOUND_EMAIL_ADDRESS?.trim() || undefined

    const dispatchResult = await dispatchEmail({
      to,
      from: `"${senderAccount.name}" <${senderAccount.email}>`,
      subject: renderedSubject,
      html: htmlBody,
      text: textBody,
      forceProvider,
      workspaceId: senderAccount.workspaceId,
      replyTo,
    })

    if (!dispatchResult.success) {
      const failedLog = await prisma.emailLog.create({
        data: {
          to,
          subject: renderedSubject,
          body: renderedBody,
          status: 'FAILED',
          leadId,
          sentById,
          campaignId: campaignId ?? null,
          senderAccountId,
        },
      }).catch(() => null)

      return {
        success: false,
        emailLogId: failedLog?.id,
        error: dispatchResult.error ?? 'Send failed',
      }
    }

    const emailLog = await prisma.emailLog.create({
      data: {
        to,
        subject: renderedSubject,
        body: renderedBody,
        status: 'SENT',
        leadId,
        sentById,
        campaignId: campaignId ?? null,
        senderAccountId,
        scheduledAt: options.scheduledAt ?? null,
        unsubscribeToken,
        providerMessageId: normalizeProviderMessageId(dispatchResult.providerMessageId),
      },
    })

    await prisma.senderAccount.update({
      where: { id: senderAccountId },
      data: { dailySent: { increment: 1 } },
    })

    return {
      success: true,
      emailLogId: emailLog.id,
      messageId: dispatchResult.providerMessageId,
      provider: dispatchResult.provider,
    }
  } catch (error) {
    console.error('[sender:sendEmail]', error)

    try {
      const failedLog = await prisma.emailLog.create({
        data: {
          to,
          subject,
          body,
          status: 'FAILED',
          leadId,
          sentById,
          campaignId: campaignId ?? null,
          senderAccountId,
        },
      })
      return {
        success: false,
        emailLogId: failedLog.id,
        error: error instanceof Error ? error.message : 'Send failed',
      }
    } catch {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Send failed',
      }
    }
  }
}
