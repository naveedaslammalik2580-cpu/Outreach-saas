import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderTemplate, buildLeadVariables } from '@/lib/email/renderer'

describe('batch sender/schedule/approve fixes', () => {
  it('renders {{firstName}} without Handlebars', () => {
    const vars = buildLeadVariables({ firstName: 'Naveed', lastName: '', email: 'a@b.c', company: '' })
    expect(renderTemplate('Hi {{firstName}},', vars)).toBe('Hi Naveed,')
    expect(renderTemplate('Hi {{unknown}}', vars)).toBe('Hi ')
  })
  it('PATCH sender sets senderBrandId mirror', () => {
    const src = readFileSync('app/api/batches/[id]/route.ts', 'utf8')
    expect(src).toContain('senderBrandId: senderAccountId ? batch.brandId : null')
  })
  it('grant migration covers approval/workitem/notification', () => {
    const sql = readFileSync('prisma/migrations/20261219210000_grant_batch_approval_workitem_notification/migration.sql', 'utf8')
    for (const t of ['BatchApproval', 'SendWorkItem', 'Notification']) expect(sql).toContain(t)
  })
})
