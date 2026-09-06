/**
 * TODO(post-deploy): This open-tracking verification test is misaligned with
 * production in two ways and is NOT a reliable check until both are addressed:
 *
 *   1. EmailLog has no providerMessageId column in prisma/schema.prisma. The
 *      provider message IDs returned by Resend/Brevo are not persisted on
 *      EmailLog, so opens cannot be resolved back to the originating email
 *      via the provider's ID. Add the column + persist it in sender.ts before
 *      relying on hosted open tracking.
 *
 *   2. The test posts { data: { email_id: ... } } but lib/webhooks/processor.ts
 *      reads payload['emailId'] at the top level. Align these once the schema
 *      gap above is closed.
 *
 * This test currently exists as a placeholder. It compiles but does not
 * verify open tracking end-to-end. See lib/webhooks/processor.ts for the
 * actual current resolution path (internal EmailLog.id from webhook payload).
 */

import 'dotenv/config'
import { PrismaClient } from '@prisma/client'

// External and mutating: require deliberate opt-in before PrismaClient is created.
if (
  process.env.ALLOW_EXTERNAL_DIAGNOSTICS !== 'true' ||
  process.env.DATABASE_OPERATIONS_ENABLED !== 'true'
) {
  console.error('[safety] External database/webhook diagnostics are disabled')
  process.exit(1)
}

const prisma = new PrismaClient()
const BASE_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
const WEBHOOK_URL = `${BASE_URL}/api/webhooks/email?provider=resend`

// ─── Helpers ──────────────────────────────────────────────────────────────────

let passed = 0
let failed = 0

function assert(label: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`  ✓ PASS  ${label}`)
    passed++
  } else {
    console.log(`  ✗ FAIL  ${label}${detail ? `  (${detail})` : ''}`)
    failed++
  }
}

async function postWebhook(emailId: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  const payload = JSON.stringify({ type: 'email.opened', data: { email_id: emailId } })
  const res = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('\n── verify-open-tracking ──────────────────────────────────────\n')

  // ── 1. Find anchor rows ───────────────────────────────────────────────────
  const user = await prisma.user.findFirst({ select: { id: true, workspaceId: true } })
  if (!user) { console.error('ABORT: no users in DB — run seed first'); process.exit(1) }

  const lead = await prisma.lead.findFirst({
    where: { workspaceId: user.workspaceId, unsubscribed: false },
    select: { id: true },
  })
  if (!lead) { console.error('ABORT: no leads in workspace — run seed first'); process.exit(1) }

  console.log(`Using workspaceId=${user.workspaceId}  userId=${user.id}  leadId=${lead.id}`)

  // ── 2. Create throwaway campaign + email log ──────────────────────────────
  const ts = Date.now()
  const providerMessageId = `test-open-${ts}`

  const campaign = await prisma.campaign.create({
    data: {
      name: `__verify-open-${ts}`,
      subject: 'verify',
      body: 'verify',
      fromEmail: 'verify@test.local',
      ownerId: user.id,
      workspaceId: user.workspaceId,
      opened: 0,
    },
  })

  const emailLog = await prisma.emailLog.create({
    data: {
      to: 'verify@test.local',
      subject: 'verify',
      body: 'verify',
      status: 'SENT',
      leadId: lead.id,
      sentById: user.id,
      campaignId: campaign.id,
    },
  })

  const campaignOpenedBefore = campaign.opened  // 0 — just created
  console.log(`\nThrowaway campaign id=${campaign.id}`)
  console.log(`Throwaway emailLog id=${emailLog.id}  providerMessageId=${providerMessageId}`)
  console.log(`Campaign.opened before webhook: ${campaignOpenedBefore}\n`)

  // ── 3. POST the open webhook ──────────────────────────────────────────────
  console.log(`POST ${WEBHOOK_URL}`)
  const first = await postWebhook(providerMessageId)
  console.log(`Response: ${first.status}  body: ${JSON.stringify(first.body)}\n`)

  assert('webhook returns 200', first.ok, `got ${first.status}`)
  assert('response body ok:true', (first.body as Record<string, unknown>)?.ok === true)

  // ── 4. Assert EmailLog updated ────────────────────────────────────────────
  const logAfterFirst = await prisma.emailLog.findUniqueOrThrow({ where: { id: emailLog.id } })
  assert('status flipped to OPENED', logAfterFirst.status === 'OPENED', `got ${logAfterFirst.status}`)
  assert('openedAt is set', logAfterFirst.openedAt !== null)

  const campaignAfterFirst = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })
  assert(
    'Campaign.opened incremented by 1',
    campaignAfterFirst.opened === campaignOpenedBefore + 1,
    `expected ${campaignOpenedBefore + 1}, got ${campaignAfterFirst.opened}`,
  )

  console.log()

  // ── 5. Replay: POST same webhook again ────────────────────────────────────
  console.log('POST again (idempotency check)...')
  const second = await postWebhook(providerMessageId)
  console.log(`Response: ${second.status}  body: ${JSON.stringify(second.body)}\n`)

  assert('replay returns 200', second.ok, `got ${second.status}`)

  const logAfterSecond = await prisma.emailLog.findUniqueOrThrow({ where: { id: emailLog.id } })
  assert(
    'openedAt unchanged after replay',
    logAfterSecond.openedAt?.getTime() === logAfterFirst.openedAt?.getTime(),
  )

  const campaignAfterSecond = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })
  assert(
    'Campaign.opened NOT incremented again',
    campaignAfterSecond.opened === campaignAfterFirst.opened,
    `expected ${campaignAfterFirst.opened}, got ${campaignAfterSecond.opened}`,
  )

  console.log()

  // ── 6. Cleanup ────────────────────────────────────────────────────────────
  await prisma.emailLog.delete({ where: { id: emailLog.id } })
  await prisma.campaign.delete({ where: { id: campaign.id } })
  console.log('Throwaway rows deleted.\n')

  // Verify cleanup
  const logGone = await prisma.emailLog.findUnique({ where: { id: emailLog.id } })
  const campaignGone = await prisma.campaign.findUnique({ where: { id: campaign.id } })
  assert('EmailLog row removed from DB', logGone === null)
  assert('Campaign row removed from DB', campaignGone === null)

  // ── 7. Summary ────────────────────────────────────────────────────────────
  console.log(`\n──────────────────────────────────────────────────────────────`)
  console.log(`Results: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main()
  .catch((err) => { console.error('ABORT:', err); process.exit(1) })
  .finally(() => prisma.$disconnect())
