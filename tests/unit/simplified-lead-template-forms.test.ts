/**
 * Simplified lead and template forms.
 *
 *   - A lead needs only an email. Name is one optional field, split into the
 *     stored first/last columns; company and phone are optional.
 *   - Spreadsheet imports accept a single full-name column.
 *   - A template needs a subject and body; a blank name defaults to the subject.
 *   - A lead with no name is shown by its email, never as a blank.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness } from './helpers/service-harness'
import { createLeadSchema, updateLeadSchema, createTemplateSchema, updateTemplateSchema } from '@/lib/api/validation'
import { joinLeadName, leadDisplayName, splitLeadName } from '@/lib/names/leadName'
import { templateNameFromSubject } from '@/lib/names/templateName'
import { buildInitialMapping, buildRows } from '@/lib/xlsx/buildRows'
import { guessImportField } from '@/lib/xlsx/normalize'
import type { ParsedWorksheet } from '@/lib/xlsx/parseWorkbook'

const ROOT = path.resolve(__dirname, '..', '..', '..')

// ── names ───────────────────────────────────────────────────────────────────

test('a single name splits into first word and the rest', () => {
  assert.deepEqual(splitLeadName('Ada'), { firstName: 'Ada', lastName: '' })
  assert.deepEqual(splitLeadName('  Ada   King  Lovelace '), { firstName: 'Ada', lastName: 'King Lovelace' })
  assert.deepEqual(splitLeadName(''), { firstName: '', lastName: '' })
  assert.deepEqual(splitLeadName(undefined), { firstName: '', lastName: '' })
})

test('a lead without a name is displayed by its email, never blank', () => {
  assert.equal(leadDisplayName({ firstName: 'Ada', lastName: 'Lovelace', email: 'a@x.invalid' }), 'Ada Lovelace')
  assert.equal(leadDisplayName({ firstName: '', lastName: '', email: 'a@x.invalid' }), 'a@x.invalid')
  assert.equal(leadDisplayName({ firstName: '', lastName: '', email: '' }), 'Unnamed lead')
  assert.equal(joinLeadName({ firstName: 'Ada', lastName: '' }), 'Ada')
})

// ── lead validation ─────────────────────────────────────────────────────────

test('a lead can be created with only a brand and an email', () => {
  const parsed = createLeadSchema.safeParse({ brandId: 'b1', email: 'only@example.invalid' })
  assert.ok(parsed.success, JSON.stringify(!parsed.success && parsed.error.errors))
  assert.equal(parsed.data.firstName, '')
  assert.equal(parsed.data.lastName, '')
  assert.equal(parsed.data.company, '')
  assert.equal(parsed.data.phone, undefined)
  assert.ok(!('name' in parsed.data), '`name` must not reach the database layer')
})

test('the email is still required and must be valid', () => {
  assert.equal(createLeadSchema.safeParse({ brandId: 'b1' }).success, false)
  assert.equal(createLeadSchema.safeParse({ brandId: 'b1', email: 'not-an-email' }).success, false)
  assert.equal(createLeadSchema.safeParse({ brandId: 'b1', email: '' }).success, false)
})

test('the single name field is split; empty optional fields are accepted', () => {
  const parsed = createLeadSchema.parse({ brandId: 'b1', name: 'Grace Brewster Hopper', email: 'g@example.invalid', company: '', phone: '' })
  assert.equal(parsed.firstName, 'Grace')
  assert.equal(parsed.lastName, 'Brewster Hopper')
  assert.equal(parsed.company, '')
  assert.equal(parsed.phone, undefined)
})

test('the legacy firstName/lastName pair is still accepted', () => {
  const parsed = createLeadSchema.parse({ brandId: 'b1', firstName: 'Ada', lastName: 'Lovelace', email: 'a@example.invalid', company: 'Engines' })
  assert.deepEqual([parsed.firstName, parsed.lastName, parsed.company], ['Ada', 'Lovelace', 'Engines'])
})

test('editing: a sent name replaces both parts, a blank name clears it, an absent name leaves it', () => {
  const renamed = updateLeadSchema.parse({ name: 'New Person' })
  assert.deepEqual([renamed.firstName, renamed.lastName], ['New', 'Person'])
  const cleared = updateLeadSchema.parse({ name: '' })
  assert.deepEqual([cleared.firstName, cleared.lastName], ['', ''])
  const untouched = updateLeadSchema.parse({ stage: 'CONTACTED' })
  assert.ok(!('firstName' in untouched) && !('lastName' in untouched) && !('company' in untouched))
  assert.equal(updateLeadSchema.parse({ phone: '' }).phone, null, 'a cleared phone is removed')
  assert.equal(updateLeadSchema.parse({ company: '' }).company, '', 'company can be cleared')
})

test('POST /api/leads stores a lead created from only an email', async () => {
  const h = createHarness()
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B', slug: 'b', status: 'ACTIVE' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: { withAuth: (handler: (r: NextRequest, c: { userId: string; workspaceId: string }) => Promise<Response>) => (r: NextRequest) => handler(r, { userId: 'admin1', workspaceId: 'forged' }) },
  } as NodeJS.Module

  const route = h.load<typeof import('../../app/api/leads/route')>('app/api/leads/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/leads', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ brandId: 'brand1', email: 'Just.Email@Example.invalid' }),
  }))
  assert.equal(res.status, 201, await res.clone().text())
  const row = h.prisma.lead.rows[0]!
  assert.equal(row['firstName'], '')
  assert.equal(row['lastName'], '')
  assert.equal(row['company'], '')
  assert.equal(row['normalizedEmail'], 'just.email@example.invalid')
})

test('the New Lead form asks for one optional name and requires only the email', () => {
  const page = fs.readFileSync(path.join(ROOT, 'app', 'leads', 'page.tsx'), 'utf8')
  assert.match(page, /<Input label="Name" placeholder="Optional" \{\.\.\.field\('name'\)\} \/>/)
  assert.match(page, /<Input label="Email" type="email" required \{\.\.\.field\('email'\)\} \/>/)
  assert.match(page, /<Input label="Company" placeholder="Optional" \{\.\.\.field\('company'\)\} \/>/)
  assert.match(page, /<Input label="Phone" type="tel" placeholder="Optional" \{\.\.\.field\('phone'\)\} \/>/)
  assert.ok(!/label="First Name"|label="Last Name"/.test(page), 'separate first/last name inputs are back')
  assert.equal((page.match(/<Input[^>]*\srequired\b/g) ?? []).length, 1, 'only the email input may be required')
})

// ── import ──────────────────────────────────────────────────────────────────

const sheet = (headers: string[], rows: string[][]): ParsedWorksheet => ({
  name: 'Leads', headers, rows, rowIndexes: rows.map((_, i) => i + 1), formulaCells: new Set(),
})

test('a "Name" or "Full name" column maps to the full-name field', () => {
  for (const header of ['Name', 'Full Name', 'full_name', 'Contact name', 'Lead name']) {
    assert.equal(guessImportField(header), 'name', header)
  }
  assert.equal(guessImportField('Contact'), '', 'an ambiguous "Contact" column is not guessed')
})

test('an import with only Email and Name columns splits names and requires nothing else', () => {
  const s = sheet(['Email', 'Name'], [
    ['ada@example.invalid', 'Ada Lovelace'],
    ['nameless@example.invalid', ''],
    ['grace@example.invalid', 'Grace'],
  ])
  const { rows, summary } = buildRows({ sheet: s, mapping: buildInitialMapping(s.headers), existingOwnerEmails: new Set() })
  assert.equal(summary.valid, 3)
  assert.deepEqual(rows.map((r) => [r.firstName, r.lastName, r.company]), [
    ['Ada', 'Lovelace', ''],
    ['', '', ''],
    ['Grace', '', ''],
  ])
})

test('separate First/Last Name cells take precedence over a full-name column', () => {
  const s = sheet(['Email', 'First Name', 'Last Name', 'Name'], [
    ['a@example.invalid', 'Augusta', 'King', 'Ada Lovelace'],
    ['b@example.invalid', '', '', 'Grace Hopper'],
  ])
  const { rows } = buildRows({ sheet: s, mapping: buildInitialMapping(s.headers), existingOwnerEmails: new Set() })
  assert.deepEqual(rows.map((r) => [r.firstName, r.lastName]), [['Augusta', 'King'], ['Grace', 'Hopper']])
})

// ── templates ───────────────────────────────────────────────────────────────

test('a template without a name is named after its subject', () => {
  const parsed = createTemplateSchema.parse({ brandId: 'b1', subject: '  Quick   question about your roadmap ', body: 'Hi' })
  assert.equal(parsed.name, 'Quick question about your roadmap')
  assert.equal(createTemplateSchema.parse({ brandId: 'b1', name: '   ', subject: 'Intro', body: 'Hi' }).name, 'Intro')
  assert.equal(createTemplateSchema.parse({ brandId: 'b1', name: 'Custom', subject: 'Intro', body: 'Hi' }).name, 'Custom')
})

test('a very long subject makes a capped name', () => {
  const name = templateNameFromSubject('x'.repeat(300))
  assert.ok(name.length <= 120)
  assert.ok(name.endsWith('…'))
})

test('subject and body are still required for a template', () => {
  assert.equal(createTemplateSchema.safeParse({ brandId: 'b1', name: 'N', body: 'Hi' }).success, false)
  assert.equal(createTemplateSchema.safeParse({ brandId: 'b1', name: 'N', subject: 'S' }).success, false)
  assert.equal(createTemplateSchema.safeParse({ brandId: 'b1', subject: '   ', body: 'Hi' }).success, false)
  assert.equal(createTemplateSchema.safeParse({ brandId: 'b1', subject: 'S', body: '   ' }).success, false)
})

test('editing a template: a blank name follows the new subject, or leaves the name alone', () => {
  const named = (v: unknown) => (v as { name?: string }).name
  assert.equal(named(updateTemplateSchema.parse({ name: '', subject: 'New subject' })), 'New subject')
  assert.ok(!('name' in updateTemplateSchema.parse({ name: '', body: 'Only the body changed' })),
    'a blank name with no subject must not wipe the stored name')
  assert.equal(named(updateTemplateSchema.parse({ name: 'Renamed' })), 'Renamed')
})

test('the New Template form marks Name optional', () => {
  const page = fs.readFileSync(path.join(ROOT, 'components', 'templates', 'TemplatesPanel.tsx'), 'utf8')
  assert.match(page, /<Input label="Name" placeholder="Optional — defaults to the subject" \{\.\.\.field\('name'\)\} \/>/)
  assert.match(page, /<Input label="Subject" required \{\.\.\.field\('subject'\)\} \/>/)
  assert.match(page, /\(\['subject', 'body'\] as const\)\.forEach/)
})
