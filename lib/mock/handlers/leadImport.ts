/**
 * XLSX lead-import routes.
 *
 * The workbook itself is parsed in the browser; these routes receive already
 * normalized rows. Their job is the part only the server can know:
 *
 *   - which emails the target user already owns (the duplicate key is
 *     workspaceId + ownerId + normalizedEmail);
 *   - which emails other users in the workspace own (an admin-only, entirely
 *     non-blocking warning that never reveals whose lead it is);
 *   - creating the leads, and the review batch that follows.
 *
 * No email is created or sent during an import.
 */
import { MAX_IMPORT_ROWS } from '@/lib/workflow/constants'
import type { ImportSummary } from '@/lib/workflow/types'
import { WORKSPACE_ID } from '../data'
import { getCurrentUser, getDb, isAdmin, nextId, nowIso } from '../store'
import { notify, notifyOwnerAndAdmins } from './notify'
import {
  asRecord,
  EMAIL_RE,
  fail,
  type MockResult,
  ok,
  resolveTargetUser,
  str,
  unauthorized,
} from './shared'

/** Emails already owned by one user, normalized for comparison. */
function ownedEmails(userId: string): Set<string> {
  return new Set(
    getDb()
      .leads.filter((l) => l.ownerId === userId)
      .map((l) => l.email.trim().toLowerCase()),
  )
}

/** Emails owned by anyone *except* the target user, in this workspace. */
function otherUsersEmails(userId: string): Set<string> {
  return new Set(
    getDb()
      .leads.filter((l) => l.ownerId !== userId)
      .map((l) => l.email.trim().toLowerCase()),
  )
}

export function handleLeadImport(
  method: string,
  path: string,
  body: unknown,
): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)
  const me = getCurrentUser()
  if (!me) return unauthorized()

  /**
   * Emails the importer needs in order to classify rows before confirming.
   * Returns only booleans-by-address for the target user plus a bare set of
   * "someone else owns this" addresses — never another user's lead record.
   */
  if (path === '/api/leads/import/context' && method === 'POST') {
    const target = resolveTargetUser(str(rec, 'targetUserId'), db.users.map((u) => u.id))
    if ('error' in target) return target.error

    return ok({
      targetUserId: target.userId,
      ownedEmails: [...ownedEmails(target.userId)],
      // Admins arrange the import, so only they receive the cross-user hint.
      otherUserEmails: isAdmin() ? [...otherUsersEmails(target.userId)] : [],
    })
  }

  if (path === '/api/leads/import' && method === 'POST') {
    const target = resolveTargetUser(str(rec, 'targetUserId'), db.users.map((u) => u.id))
    if ('error' in target) return target.error

    const rows = Array.isArray(rec['leads']) ? (rec['leads'] as unknown[]) : []
    if (rows.length === 0) return fail('No rows to import.', 400)
    if (rows.length > MAX_IMPORT_ROWS) {
      return fail(`An import may contain at most ${MAX_IMPORT_ROWS} rows.`, 422)
    }

    const owned = ownedEmails(target.userId)
    const seen = new Set<string>()

    let imported = 0
    let duplicateInFile = 0
    let duplicateForUser = 0
    let invalid = 0

    for (const row of rows) {
      const r = asRecord(row)
      const email = (str(r, 'email') ?? '').trim().toLowerCase()

      if (!email || !EMAIL_RE.test(email)) {
        invalid += 1
        continue
      }
      if (seen.has(email)) {
        duplicateInFile += 1
        continue
      }
      seen.add(email)
      // The same user may not own an email twice; other users are untouched.
      if (owned.has(email)) {
        duplicateForUser += 1
        continue
      }

      const now = nowIso()
      db.leads.unshift({
        id: nextId('lead'),
        firstName: str(r, 'firstName') ?? '',
        lastName: str(r, 'lastName') ?? '',
        email,
        company: str(r, 'company') ?? '',
        phone: str(r, 'phone') || null,
        linkedinUrl: str(r, 'linkedinUrl') || null,
        notes: str(r, 'notes') || null,
        stage: 'NEW',
        unsubscribed: false,
        repliedAt: null,
        replyHandled: false,
        country: null,
        subscribers: null,
        channelUrl: null,
        ownerId: target.userId,
        workspaceId: WORKSPACE_ID,
        createdAt: now,
        updatedAt: now,
      })
      owned.add(email)
      imported += 1
    }

    const skipped = duplicateInFile + duplicateForUser
    const summary: ImportSummary = {
      totalRows: rows.length,
      valid: imported,
      invalid,
      duplicateInFile,
      duplicateForUser,
      imported,
      skipped,
    }

    const importId = nextId('imp')
    const ownerName = db.users.find((u) => u.id === target.userId)?.name ?? 'a member'

    db.activity.unshift({
      id: nextId('act'),
      action: 'LEAD_IMPORTED',
      description: `Imported ${imported} lead(s) from an Excel workbook for ${ownerName}`,
      createdAt: nowIso(),
      userId: me.id,
      user: { name: me.name },
    })

    notifyOwnerAndAdmins({
      userId: target.userId,
      type: 'IMPORT_COMPLETED',
      title: 'Import completed',
      message: `${imported} lead${imported === 1 ? '' : 's'} imported from your workbook.`,
      adminMessage: `${imported} lead${imported === 1 ? '' : 's'} imported for ${ownerName}.`,
      href: '/leads',
      dedupeKey: `import:${importId}`,
    })

    if (invalid + skipped > 0) {
      const parts: string[] = []
      if (invalid) parts.push(`${invalid} invalid`)
      if (duplicateInFile) parts.push(`${duplicateInFile} duplicated in the file`)
      if (duplicateForUser) parts.push(`${duplicateForUser} already owned by this user`)
      notify({
        userId: target.userId,
        type: 'IMPORT_ROWS_REJECTED',
        title: `${invalid + skipped} row${invalid + skipped === 1 ? '' : 's'} were not imported`,
        message: `${parts.join(', ')}.`,
        href: '/leads',
        dedupeKey: `import-rejected:${importId}`,
      })
    }

    return ok({ ...summary, importId, targetUserId: target.userId })
  }

  return null
}
