import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

test('mailbox provider is accepted without a schema migration', () => {
  assert.match(read('prisma/schema.prisma'), /emailProvider\s+String/)
  assert.match(read('lib/api/validation.ts'), /'mailbox', 'auto', 'brevo', 'resend'/)
})

test('mailbox mode fails closed instead of falling back to Brevo or Resend', () => {
  const sendEmail = read('lib/email/sendEmail.ts')
  const mailboxGuard = sendEmail.indexOf("forceProvider === 'mailbox'")
  const candidates = sendEmail.indexOf('Candidates in order')
  assert.ok(mailboxGuard > -1 && mailboxGuard < candidates)
  assert.match(sendEmail, /gmail_not_connected/)
})

test('settings General tab has mailbox first and no plan or created rows', () => {
  assert.match(read('app/settings/page.tsx'), /label: 'General'/)
  const panel = read('components/settings/WorkspaceSettingsPanel.tsx')
  assert.ok(panel.indexOf('My Gmail mailbox') < panel.indexOf("title: 'Auto'"))
  assert.doesNotMatch(panel, />Plan<|>Created</)
})
