/**
 * Email delivery diagnostic script.
 *
 * Sends one test email through each configured provider and prints the
 * complete raw response so you can see exactly what the API returns.
 *
 * The Brevo block replicates lib/email/providers/brevo.ts:sendViaBrevo
 * (same HTTP call, same headers) but captures the full status code and
 * response body instead of only the parsed result.
 *
 * The Resend block calls sendViaResend from the existing module directly
 * and also surfaces the raw SDK result/error object.
 *
 * Usage:
 *   npx tsx scripts/manual/email-diagnostic.ts <to> <from-email> [from-name]
 *
 * Examples:
 *   npx tsx scripts/manual/email-diagnostic.ts test@example.com sender@yourdomain.com "Outreach Test"
 *   npx tsx scripts/manual/email-diagnostic.ts test@example.com you@gmail.com "My Name"
 *
 * Required env vars (loaded from .env):
 *   BREVO_API_KEY   – for Brevo test
 *   RESEND_API_KEY  – for Resend test
 */

import 'dotenv/config'
import { sendViaResend } from '../../lib/email/providers/resend'

// External and mutating: require two deliberate, exact opt-ins before parsing
// destinations, reading provider keys, or constructing provider clients.
if (
  process.env.ALLOW_EXTERNAL_DIAGNOSTICS !== 'true' ||
  process.env.EMAIL_DELIVERY_ENABLED !== 'true'
) {
  console.error('[safety] External email diagnostics are disabled')
  process.exit(1)
}

// ─── CLI args ─────────────────────────────────────────────────────────────────

const [, , to, fromEmail, fromNameArg] = process.argv

if (!to || !fromEmail) {
  console.error('Usage: npx tsx scripts/manual/email-diagnostic.ts <to-email> <from-email> [from-name]')
  console.error('Example: npx tsx scripts/manual/email-diagnostic.ts you@gmail.com sender@yourdomain.com "Test Sender"')
  process.exit(1)
}

const fromName = fromNameArg ?? 'Outreach Diagnostic'
const fromHeader = `"${fromName}" <${fromEmail}>`
const fromDomain = fromEmail.split('@')[1]?.toLowerCase() ?? ''

const FREE_DOMAINS = new Set([
  'gmail.com', 'yahoo.com', 'yahoo.co.uk', 'outlook.com',
  'hotmail.com', 'live.com', 'icloud.com', 'me.com',
])

const TEST_SUBJECT = '[Outreach Diagnostic] Email delivery test'
const TEST_HTML = '<p>This is an automated delivery diagnostic from Outreach. If you received this, the provider accepted and forwarded the message.</p>'
const TEST_TEXT = 'This is an automated delivery diagnostic from Outreach. If you received this, the provider accepted and forwarded the message.'

// ─── Helpers ─────────────────────────────────────────────────────────────────

function maskKey(key: string | undefined): string {
  if (!key) return '(not set)'
  return key.slice(0, 6) + '…' + key.slice(-4)
}

function printSeparator(label: string) {
  console.log(`\n${'─'.repeat(60)}`)
  console.log(`  ${label}`)
  console.log('─'.repeat(60))
}

// ─── Config summary ───────────────────────────────────────────────────────────

printSeparator('CONFIGURATION CHECK')
console.log('  To:            ', to)
console.log('  From:          ', fromHeader)
console.log('  From domain:   ', fromDomain)
console.log('  BREVO_API_KEY: ', process.env.BREVO_API_KEY ? `✅ present (${maskKey(process.env.BREVO_API_KEY)})` : '❌ missing')
console.log('  RESEND_API_KEY:', process.env.RESEND_API_KEY ? `✅ present (${maskKey(process.env.RESEND_API_KEY)})` : '❌ missing')
console.log('  BREVO_DAILY_LIMIT:    ', process.env.BREVO_DAILY_LIMIT ?? '300 (default)')
console.log('  RESEND_MONTHLY_LIMIT: ', process.env.RESEND_MONTHLY_LIMIT ?? '3000 (default)')

if (FREE_DOMAINS.has(fromDomain)) {
  console.log(`\n  🚨 DMARC ALERT: FROM domain "@${fromDomain}" is a free email provider.`)
  console.log(`     ${fromDomain} publishes DMARC p=reject.`)
  console.log('     Brevo/Resend cannot sign with Google/Yahoo DKIM, so DMARC alignment fails.')
  console.log('     Receiving servers MUST reject these emails — Brevo accepting the send')
  console.log('     does NOT mean they arrive. Change the FROM to a domain you own.')
}

// ─── Brevo test ───────────────────────────────────────────────────────────────

printSeparator('BREVO TEST')

async function testBrevo() {
  const apiKey = process.env.BREVO_API_KEY
  if (!apiKey) {
    console.log('  SKIPPED — BREVO_API_KEY not set')
    return
  }

  // Mirror lib/email/providers/brevo.ts:sendViaBrevo exactly,
  // but capture the full HTTP status and raw body for diagnostic output.
  const fromMatch = /^"?([^"<]+)"?\s*<([^>]+)>$/.exec(fromHeader)
  const senderName = fromMatch ? fromMatch[1].trim() : fromName
  const senderEmail = fromMatch ? fromMatch[2].trim() : fromEmail

  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: to }],
    subject: TEST_SUBJECT,
    htmlContent: TEST_HTML,
    textContent: TEST_TEXT,
  }

  console.log('  Provider:   Brevo (api.brevo.com/v3/smtp/email)')
  console.log('  FROM header:', fromHeader)
  console.log('  Payload sender field:', JSON.stringify(payload.sender))
  console.log('\n  Calling Brevo API…')

  let httpStatus: number
  let rawBody: unknown

  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    })

    httpStatus = response.status
    rawBody = await response.json().catch(() => '(non-JSON response)')
  } catch (err) {
    console.log('  ❌ Network error:', err instanceof Error ? err.message : String(err))
    return
  }

  console.log('\n  ── Raw Brevo response ──────────────────────────')
  console.log('  HTTP status:', httpStatus)
  console.log('  Body:', JSON.stringify(rawBody, null, 4).split('\n').map((l) => '  ' + l).join('\n'))

  if (httpStatus >= 200 && httpStatus < 300) {
    const messageId = rawBody && typeof rawBody === 'object' && 'messageId' in rawBody
      ? (rawBody as Record<string, unknown>).messageId
      : '(not returned)'
    console.log('\n  ✅ Brevo ACCEPTED the message (HTTP', httpStatus, ')')
    console.log('  Brevo message ID:', messageId)
    console.log('\n  ⚠️  ACCEPTED BY BREVO ≠ DELIVERED TO INBOX')
    console.log('     Look up this message ID in Brevo Dashboard → Transactional → Logs')
    console.log('     to see if it was delivered, bounced, or rejected downstream.')
    if (FREE_DOMAINS.has(fromDomain)) {
      console.log('\n  🚨 This send will almost certainly NOT arrive because the FROM')
      console.log(`     domain "@${fromDomain}" fails DMARC at the receiving server.`)
    }
  } else {
    console.log('\n  ❌ Brevo REJECTED the message (HTTP', httpStatus, ')')
    console.log('  Check the error above for the rejection reason.')
  }
}

// ─── Resend test ──────────────────────────────────────────────────────────────

printSeparator('RESEND TEST')

async function testResend() {
  if (!process.env.RESEND_API_KEY) {
    console.log('  SKIPPED — RESEND_API_KEY not set')
    return
  }

  console.log('  Provider:   Resend (via Resend SDK)')
  console.log('  FROM header:', fromHeader)
  console.log('\n  Calling sendViaResend (lib/email/providers/resend.ts)…')

  // Call the existing provider function directly — this IS the production code path.
  const result = await sendViaResend({
    to,
    from: fromHeader,
    subject: TEST_SUBJECT,
    html: TEST_HTML,
    text: TEST_TEXT,
  })

  console.log('\n  ── Full sendViaResend result object ────────────')
  console.log('  ', JSON.stringify(result, null, 4).split('\n').map((l) => '  ' + l).join('\n'))

  if (result.success) {
    console.log('\n  ✅ Resend ACCEPTED the message')
    console.log('  Resend message ID:', result.providerMessageId ?? '(none)')
    console.log('\n  ⚠️  ACCEPTED BY RESEND ≠ DELIVERED TO INBOX')
    console.log('     Look up this message ID in Resend Dashboard → Emails')
    console.log('     to see whether it was delivered or rejected.')
    if (FREE_DOMAINS.has(fromDomain)) {
      console.log('\n  🚨 Resend cannot pass DMARC for a @' + fromDomain + ' FROM address.')
      console.log('     Receiving mail servers will reject based on Google/Yahoo DMARC p=reject.')
    }
  } else {
    console.log('\n  ❌ Resend rejected or failed:', result.error)
  }
}

// ─── Run ─────────────────────────────────────────────────────────────────────

async function main() {
  await testBrevo()
  await testResend()

  printSeparator('SUMMARY')
  console.log('  FROM address used:', fromHeader)
  if (FREE_DOMAINS.has(fromDomain)) {
    console.log(`\n  ROOT CAUSE: @${fromDomain} is a free-provider domain.`)
    console.log('  Provider accepting the send does NOT mean it arrives.')
    console.log('  Fix: use a domain you own (e.g. you@yourcompany.com) and')
    console.log('  verify it in the Brevo/Resend dashboard (SPF + DKIM).')
  } else {
    console.log('  FROM domain appears to be a custom domain.')
    console.log('  If emails still do not arrive, check:')
    console.log('    1. SPF record includes Brevo (spf.sendinblue.com) or Resend (amazonses.com)')
    console.log('    2. DKIM is verified in provider dashboard')
    console.log('    3. DMARC policy (start with p=none to monitor)')
    console.log('    4. Recipient spam folder')
    console.log('    5. Provider activity logs for delivery status on the message ID above')
  }
  console.log()
}

main().catch((err) => {
  console.error('Fatal error:', err instanceof Error ? err.message : err)
  process.exit(1)
})
