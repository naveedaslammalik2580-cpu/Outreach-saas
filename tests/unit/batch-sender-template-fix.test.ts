import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderTemplate, buildLeadVariables } from '../../lib/email/renderer'

test('renders {{firstName}} without Handlebars', () => {
  const vars = buildLeadVariables({ firstName: 'Naveed', lastName: '', email: 'a@b.c', company: '' })
  assert.equal(renderTemplate('Hi {{firstName}},', vars), 'Hi Naveed,')
  assert.equal(renderTemplate('Hi {{unknown}}', vars), 'Hi ')
})

test('PATCH sender sets senderBrandId mirror', () => {
  const src = readFileSync('app/api/batches/[id]/route.ts', 'utf8')
  assert.ok(src.includes('senderBrandId: senderAccountId ? batch.brandId : null'))
})

test('grant migration covers approval/workitem/notification', () => {
  const sql = readFileSync('prisma/migrations/20261219210000_grant_batch_approval_workitem_notification/migration.sql', 'utf8')
  for (const t of ['BatchApproval', 'SendWorkItem', 'Notification']) assert.ok(sql.includes(t), t)
})
