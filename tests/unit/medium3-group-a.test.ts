/**
 * Medium batch 3 GROUP A (#32-#35, #37-#41) — source-level regression guards.
 * These assert the safety invariants in the edited modules without a DB:
 * each test names the finding whose regression it would catch.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Normalize CRLF/CR to LF: on Windows checkouts source files carry \r\n, and
// multi-line regexes below (e.g. #35's \n\s* spans) must not depend on that.
const read = (p: string) =>
  readFileSync(join(process.cwd(), p), 'utf8').replace(/\r\n?/g, '\n')

test('#32 worker retry uses attempt-scoped idempotency key', () => {
  const worker = read('lib/server/worker.ts')
  assert.match(worker, /idempotencyKey: `\$\{item\.idempotencyKey\}:attempt:\$\{item\.attempts\}`/)
})

test('#32 retry engine excludes batch/campaign/sequence and uncertain logs', () => {
  const engine = read('lib/retry/engine.ts')
  assert.match(engine, /batchId: null/)
  assert.match(engine, /outcome: SendOutcome\.FAILED/)
  assert.match(engine, /SEQUENCE_FOLLOWUP/)
  assert.match(engine, /existingRetries\.some\(\(r\) => r\.success\)/)
})

test('#33 worker releases claim on exception and continues; permanent retries dead-letter', () => {
  assert.match(read('lib/server/worker.ts'), /releaseAfterException/)
  assert.match(read('lib/retry/engine.ts'), /PERMANENT_REASONS/)
})

test('#34 failed/uncertain step skips later steps so batch can settle', () => {
  const worker = read('lib/server/worker.ts')
  assert.match(worker, /PREVIOUS_STEP_FAILED/)
  assert.match(read('lib/server/batches.ts'), /PREVIOUS_STEP_FAILED/)
})

test('#35 sender change on approved batch requires re-approval, no silent resume', () => {
  const batches = read('lib/server/batches.ts')
  assert.match(batches, /SENDER_CHANGED_REAPPROVAL_REQUIRED/)
  // Approved + different sender parks paused; the SCHEDULED resume branch is
  // only reachable when the sender did not change from the approved one.
  assert.match(batches, /batch\.approvedSnapshot && batch\.senderAccountId !== senderAccountId\n\s*\? \{\n\s*state: BatchState\.PAUSED_SENDER_CHANGE_REQUIRED/)
})

test('#37 reply stop cancels CLAIMED work and campaign enrolments; any repliedAt stops', () => {
  const batches = read('lib/server/batches.ts')
  assert.match(batches, /WorkItemState\.PENDING, WorkItemState\.CLAIMED/)
  assert.match(batches, /campaignLead\.updateMany/)
  assert.match(read('lib/server/worker.ts'), /if \(replied\?\.repliedAt\)/)
  assert.match(read('lib/email/dispatcher.ts'), /lead\.repliedAt/)
})

test('#38 campaign snapshot v2 binds recipients/sender/provider; add/remove transactional', () => {
  const approval = read('lib/server/campaignApproval.ts')
  assert.match(approval, /'v2'/)
  assert.match(approval, /recipientLeadIds/)
  assert.match(approval, /senderIdentity/)
  const campaigns = read('lib/db/campaigns.ts')
  assert.equal((campaigns.match(/prisma\.\$transaction/g) ?? []).length >= 3, true)
  assert.match(campaigns, /MATERIAL_CAMPAIGN_FIELDS/)
})

test('#39 counters recomputed absolute, conditional transitions, followUpDays forced off', () => {
  const dispatcher = read('lib/email/dispatcher.ts')
  assert.doesNotMatch(dispatcher, /increment: result\.sent/)
  assert.match(dispatcher, /emailLog\.count/)
  assert.match(read('lib/db/campaigns.ts'), /followUpDays: 0/)
})

test('#40 job lock renewal failure is surfaced', () => {
  assert.match(read('lib/jobs/runner.ts'), /Lock lost during run/)
})

test('#41 warmup never demotes on dailySent 0; promotion age-gated', () => {
  const warmup = read('lib/jobs/warmup-checker.ts')
  assert.doesNotMatch(warmup, /if \([^)]*dailySent === 0/)
  assert.match(warmup, /7 \* 24 \* 60 \* 60 \* 1000/)
})

test('#41 daily reset aligned to workspace timezone', () => {
  assert.match(read('lib/jobs/reset-daily-limits.ts'), /isLocalMidnightHour/)
  assert.match(read('lib/jobs/schedule.ts'), /reset-daily-limits', schedule: '5 \* \* \* \*'/)
  assert.doesNotMatch(read('components/campaigns/CampaignsPanel.tsx'), /Follow-up Days/)
})
