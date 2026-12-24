/**
 * Phase 1D cleanup guards: no SMTP transport or copy, no global
 * "send all due follow-ups" control, transparent warmup limit display.
 * Per-batch send-due recovery must stay until automatic scheduling is proven.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

test('1D: account email is Resend-only, no SMTP transport or welcome copy', () => {
  const transactional = read('lib/email/transactional.ts')
  assert.doesNotMatch(transactional, /smtp/i)
  assert.doesNotMatch(transactional, /TRANSACTIONAL_EMAIL_TRANSPORT/)
  assert.match(transactional, /Outreach sends from your own Gmail mailbox/)
  assert.doesNotMatch(read('.env.example'), /SMTP_|TRANSACTIONAL_EMAIL_TRANSPORT/)
})

test('1D: no global send-all-due control; per-batch recovery stays', () => {
  const list = read('components/followups/AutomatedStepsList.tsx')
  assert.doesNotMatch(list, /Send all due follow-ups/)
  assert.doesNotMatch(list, /sendAllDue/)
  const controls = read('components/batches/BatchControls.tsx')
  assert.match(controls, /Send due follow-ups/)
})

test('1D: sender row shows the effective (warmup-capped) daily limit', () => {
  const panel = read('components/sender-accounts/SenderAccountsPanel.tsx')
  assert.match(panel, /effectiveSenderDailyLimit\(a\)/)
  assert.match(panel, /Daily sending limit while this mailbox warms up/)
})
