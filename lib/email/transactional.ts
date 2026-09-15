import { Resend } from 'resend'
import { escapeHtml } from '@/lib/security/sanitiser'
import { assertEmailDeliveryEnabled } from '@/lib/safety/controls'
import { recordProviderUsage } from './sendEmail'

const FROM = () => process.env.RESEND_FROM_EMAIL ?? 'onboarding@resend.dev'

function getResend(): Resend {
  assertEmailDeliveryEnabled()
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error('RESEND_API_KEY is not configured')
  return new Resend(key)
}

/**
 * Sends through Resend and counts an accepted message against Resend's allowance.
 *
 * Account email shares Resend's daily and monthly limits with outreach routed to
 * Resend, so it is counted too — otherwise outreach could be sent to Resend after
 * its daily allowance was already used up by verification mail. A rejected send
 * is logged and not counted; it does not throw, matching the previous behaviour
 * where the SDK's error result was ignored by callers.
 */
async function sendAndCount(payload: Parameters<Resend['emails']['send']>[0]): Promise<void> {
  const { error } = await getResend().emails.send(payload)
  if (error) {
    console.error('[transactional:send]', error.name, error.message)
    return
  }
  await recordProviderUsage('resend')
}

function emailWrapper(content: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Outreach</title></head>
<body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f9;padding:40px 20px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <tr>
          <td style="background:#0a0a0f;padding:24px 32px;">
            <span style="font-size:20px;font-weight:800;color:#f0f0f8;letter-spacing:-0.5px;">
              out<span style="color:#4f8ef7;">reach</span>
            </span>
          </td>
        </tr>
        <tr>
          <td style="padding:32px;">
            ${content}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 32px 24px;border-top:1px solid #eee;">
            <p style="margin:0;font-size:12px;color:#999;">Outreach · Email Outreach Platform</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`
}

function ctaButton(url: string, label: string): string {
  return `<a href="${url}" style="display:inline-block;padding:12px 28px;background:#4f8ef7;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;margin:20px 0;">${label}</a>`
}

export async function sendPasswordResetEmail({
  to,
  resetUrl,
  name,
}: {
  to: string
  resetUrl: string
  name: string
}): Promise<void> {
  const safeName = escapeHtml(name)
  const html = emailWrapper(`
    <h2 style="margin:0 0 8px;font-size:20px;color:#1a1a2e;">Reset your password</h2>
    <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">Hi ${safeName},</p>
    <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
      Click the button below to reset your password. This link expires in <strong>1 hour</strong>.
    </p>
    ${ctaButton(resetUrl, 'Reset Password')}
    <p style="margin:24px 0 0;font-size:13px;color:#888;line-height:1.5;">
      If you didn't request a password reset, you can safely ignore this email.
      Your password will not change.
    </p>
  `)

  const text = `Hi ${name},\n\nReset your Outreach password by visiting:\n${resetUrl}\n\nThis link expires in 1 hour.\n\nIf you didn't request this, ignore this email.`

  await sendAndCount({
    from: `Outreach <${FROM()}>`,
    to,
    subject: 'Reset your Outreach password',
    html,
    text,
  })
}

export async function sendVerificationEmail({
  to,
  verifyUrl,
  name,
}: {
  to: string
  verifyUrl: string
  name: string
}): Promise<void> {
  const safeName = escapeHtml(name)
  const html = emailWrapper(`
    <h2 style="margin:0 0 8px;font-size:20px;color:#1a1a2e;">Verify your email</h2>
    <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">Hi ${safeName}, welcome to Outreach!</p>
    <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
      Click below to verify your email address and activate your account.
    </p>
    ${ctaButton(verifyUrl, 'Verify Email')}
    <p style="margin:24px 0 0;font-size:13px;color:#888;line-height:1.5;">
      This link expires in 24 hours. If you didn't create an Outreach account, ignore this email.
    </p>
  `)

  const text = `Hi ${name}, welcome to Outreach!\n\nVerify your email by visiting:\n${verifyUrl}\n\nThis link expires in 24 hours.`

  await sendAndCount({
    from: `Outreach <${FROM()}>`,
    to,
    subject: 'Verify your Outreach email',
    html,
    text,
  })
}

export async function sendWelcomeEmail({
  to,
  name,
  workspaceName,
}: {
  to: string
  name: string
  workspaceName: string
}): Promise<void> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  const safeName = escapeHtml(name)
  const safeWorkspaceName = escapeHtml(workspaceName)

  const html = emailWrapper(`
    <h2 style="margin:0 0 8px;font-size:20px;color:#1a1a2e;">Welcome to Outreach, ${safeName}!</h2>
    <p style="margin:0 0 16px;font-size:15px;color:#444;line-height:1.6;">
      Your workspace <strong>${safeWorkspaceName}</strong> is ready. Here's how to get started:
    </p>
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eee;">
          <span style="display:inline-block;width:24px;height:24px;background:#4f8ef7;color:#fff;border-radius:50%;text-align:center;line-height:24px;font-size:13px;font-weight:700;margin-right:12px;">1</span>
          <span style="font-size:14px;color:#333;font-weight:600;">Add a sender account</span>
          <span style="font-size:13px;color:#888;margin-left:8px;">Connect your SMTP email to start sending</span>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eee;">
          <span style="display:inline-block;width:24px;height:24px;background:#4f8ef7;color:#fff;border-radius:50%;text-align:center;line-height:24px;font-size:13px;font-weight:700;margin-right:12px;">2</span>
          <span style="font-size:14px;color:#333;font-weight:600;">Create an email template</span>
          <span style="font-size:13px;color:#888;margin-left:8px;">Write your first personalised outreach message</span>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 0;">
          <span style="display:inline-block;width:24px;height:24px;background:#4f8ef7;color:#fff;border-radius:50%;text-align:center;line-height:24px;font-size:13px;font-weight:700;margin-right:12px;">3</span>
          <span style="font-size:14px;color:#333;font-weight:600;">Add leads and launch a campaign</span>
          <span style="font-size:13px;color:#888;margin-left:8px;">Import an Excel workbook or add leads one by one</span>
        </td>
      </tr>
    </table>
    ${ctaButton(`${appUrl}/dashboard`, 'Go to Dashboard')}
  `)

  const text = `Welcome to Outreach, ${name}!\n\nYour workspace "${workspaceName}" is ready.\n\nGet started:\n1. Add a sender account (Settings → Sender Accounts)\n2. Create an email template\n3. Add leads and launch a campaign\n\nDashboard: ${appUrl}/dashboard`

  await sendAndCount({
    from: `Outreach <${FROM()}>`,
    to,
    // Plain text subject — no HTML escaping needed
    subject: `Welcome to Outreach, ${name}!`,
    html,
    text,
  })
}
