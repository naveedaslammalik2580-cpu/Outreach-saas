/**
 * End-to-end email send test.
 * Usage:
 *   npx ts-node --compiler-options '{"module":"CommonJS"}' scripts/manual/test-send.ts
 *
 * Required env vars: BREVO_API_KEY and/or RESEND_API_KEY, NEXT_PUBLIC_APP_URL,
 * TEST_WORKSPACE_ID (the workspace whose suppression list the test send is
 * checked against — outreach sends are refused without a workspace)
 * Optional: BREVO_DAILY_LIMIT, RESEND_MONTHLY_LIMIT
 *
 * Edit TO, FROM_EMAIL, FROM_NAME below before running.
 */

import 'dotenv/config'
import { sendEmail } from '../../lib/email/sendEmail'

const TO = 'you@example.com'           // ← change to your real address
const FROM_EMAIL = 'test@yourdomain.com' // ← must be verified in Brevo / Resend
const FROM_NAME = 'Outreach Test'

async function main() {
  if (
    process.env.ALLOW_EXTERNAL_DIAGNOSTICS !== 'true' ||
    process.env.EMAIL_DELIVERY_ENABLED !== 'true'
  ) {
    throw new Error(
      'External email diagnostics are disabled by server safety controls',
    )
  }

  console.log('\n🚀 test-send: starting\n')
  console.log('  BREVO_API_KEY  :', process.env.BREVO_API_KEY ? '✅ set' : '❌ missing')
  console.log('  RESEND_API_KEY :', process.env.RESEND_API_KEY ? '✅ set' : '❌ missing')
  console.log('  BREVO_DAILY_LIMIT   :', process.env.BREVO_DAILY_LIMIT ?? '300 (default)')
  console.log('  RESEND_MONTHLY_LIMIT:', process.env.RESEND_MONTHLY_LIMIT ?? '3000 (default)')
  const workspaceId = process.env.TEST_WORKSPACE_ID?.trim()
  if (!workspaceId) {
    throw new Error('TEST_WORKSPACE_ID is not set; outreach sends require a workspace for the suppression check')
  }
  console.log()

  // Test 1 — auto routing
  console.log('── Test 1: auto routing ──')
  const autoResult = await sendEmail({
    to: TO,
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    subject: '[Outreach test] Auto routing',
    html: '<p>Auto-routing test from Outreach. If you see this, at least one provider is working.</p>',
    text: 'Auto-routing test from Outreach. If you see this, at least one provider is working.',
    forceProvider: 'auto',
    workspaceId,
  })
  console.log('  result:', autoResult)
  console.log()

  // Test 2 — force Brevo
  console.log('── Test 2: force Brevo ──')
  const brevoResult = await sendEmail({
    to: TO,
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    subject: '[Outreach test] Brevo forced',
    html: '<p>Brevo forced-provider test.</p>',
    text: 'Brevo forced-provider test.',
    forceProvider: 'brevo',
    workspaceId,
  })
  console.log('  result:', brevoResult)
  console.log()

  // Test 3 — force Resend
  console.log('── Test 3: force Resend ──')
  const resendResult = await sendEmail({
    to: TO,
    from: `"${FROM_NAME}" <${FROM_EMAIL}>`,
    subject: '[Outreach test] Resend forced',
    html: '<p>Resend forced-provider test.</p>',
    text: 'Resend forced-provider test.',
    forceProvider: 'resend',
    workspaceId,
  })
  console.log('  result:', resendResult)
  console.log()

  const anySuccess = autoResult.success || brevoResult.success || resendResult.success
  console.log(anySuccess ? '✅ At least one test passed.' : '❌ All tests failed — check API keys and from-domain verification.')
  process.exit(anySuccess ? 0 : 1)
}

main().catch((err) => {
  console.error('Fatal:', err)
  process.exit(1)
})
