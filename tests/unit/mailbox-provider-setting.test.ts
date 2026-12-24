import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

import { updateWorkspaceSchema } from '@/lib/api/validation'

test('workspace settings accept timezone changes and reject retired provider choices', () => {
  assert.ok(updateWorkspaceSchema.safeParse({ timezone: 'UTC' }).success)
  for (const emailProvider of ['resend', 'auto', 'mailbox']) {
    assert.equal(updateWorkspaceSchema.safeParse({ emailProvider }).success, false)
  }
  assert.doesNotMatch(read('components/settings/WorkspaceSettingsPanel.tsx'), /emailProvider|Resend/)
  assert.doesNotMatch(read('lib/server/dispatch.ts'), /emailProvider|forceProvider/)
  assert.doesNotMatch(read('lib/email/sendEmail.ts'), /sendViaResend|RESEND_API_KEY|emailUsage/)
})
