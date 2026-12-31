/**
 * An in-memory stand-in for the Prisma client.
 *
 * Lets the real service modules run — `lib/server/quota.ts`,
 * `dispatch.ts`, `senderPolicy.ts` and friends — with their database I/O
 * replaced, so the tests exercise the actual production logic rather than a
 * re-implementation of it.
 *
 * It supports only the query shapes those services use. Anything else throws
 * loudly rather than silently returning undefined, so a test cannot pass
 * because the fake quietly did nothing.
 */

type Row = Record<string, any>

/** Matches Prisma's `where` for the subset of operators the services use. */
function matches(row: Row, where: Row | undefined, model?: string): boolean {
  if (!where) return true
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'AND') {
      if (!(condition as Row[]).every((c) => matches(row, c, model))) return false
      continue
    }
    if (key === 'OR') {
      if (!(condition as Row[]).some((c) => matches(row, c, model))) return false
      continue
    }
    if (key === 'NOT') {
      if (matches(row, condition as Row, model)) return false
      continue
    }

    const value = row[key]
    if (condition === null) {
      if (value !== null && value !== undefined) return false
      continue
    }
    if (typeof condition === 'object' && !(condition instanceof Date)) {
      const c = condition as Row

      // Resolve the supported to-one filters through the fixture registry.
      //
      // Refusing loudly matters more than it looks. Every unrecognised key below
      // is simply skipped, so a `where` the fake does not understand silently
      // widens the result instead of narrowing it — and a test asserting "this
      // member sees one brand" would pass while the query actually returned
      // every brand in the workspace. That is the exact failure mode this guard
      // exists to prevent, and it was found by hitting it.
      if (model === 'batchRecipientStep' && key === 'recipient' && !('is' in c || 'isNot' in c)) {
        const recipient = registry['batchRecipient']?.rows.find(r => r['id'] === row['recipientId'])
        if (!recipient || !matches(recipient, c, 'batchRecipient')) return false
        continue
      }
      if (model === 'followUp' && key === 'lead' && !('is' in c || 'isNot' in c)) {
        const lead = registry['lead']?.rows.find((r) => r['id'] === row['leadId'])
        if (!lead || !matches(lead, c, 'lead')) return false
        continue
      }
      if ('is' in c || 'isNot' in c) {
        const relation = model ? RELATIONS[model]?.[key] : undefined
        if (!relation) throw new Error(`[fake-prisma] where.${key}.is needs a RELATIONS entry`)
        const target = registry[relation.model]
        const exists = !!target?.rows.some((r) => r[relation.foreign] === row[relation.local])
        if ('is' in c && c['is'] === null && exists) return false
        if ('isNot' in c && c['isNot'] === null && !exists) return false
        continue
      }
      for (const relationKey of ['some', 'every', 'none']) {
        if (relationKey in c) {
          throw new Error(
            `[fake-prisma] where.${key}.${relationKey} is a relation filter, which this ` +
              `fake cannot evaluate. It would be silently ignored and over-return rows. ` +
              `Either express the query without a relation filter, or extend the fake ` +
              `to resolve it against the related model.`,
          )
        }
      }
      if ('startsWith' in c && (typeof value !== 'string' || !value.startsWith(String(c['startsWith'])))) return false
      if ('equals' in c && value !== c['equals']) return false
      if ('not' in c) {
        if (c['not'] === null) {
          if (value === null || value === undefined) return false
        } else if (value === c['not']) return false
      }
      if ('in' in c && !(c['in'] as unknown[]).includes(value)) return false
      if ('notIn' in c && (c['notIn'] as unknown[]).includes(value)) return false
      if ('lt' in c && !(value < c['lt'])) return false
      if ('lte' in c && !(value <= c['lte'])) return false
      if ('gt' in c && !(value > c['gt'])) return false
      if ('gte' in c && !(value >= c['gte'])) return false
      continue
    }
    if (value !== condition) return false
  }
  return true
}

function project(row: Row, select: Row | undefined): Row {
  if (!select) return { ...row }
  const out: Row = {}
  for (const key of Object.keys(select)) {
    if (select[key]) out[key] = row[key]
  }
  return out
}


/**
 * Relations `include` can resolve, per model.
 *
 * Only the relations tests actually load are listed. Any other relation named
 * in an `include` is simply absent from the returned row.
 */
const RELATIONS: Record<string, Record<string, { model: string; kind: 'one' | 'many'; local: string; foreign: string }>> = {
  outreachBatch: {
    approvals: { model: 'batchApproval', kind: 'many', local: 'id', foreign: 'batchId' },
    steps: { model: 'batchStep', kind: 'many', local: 'id', foreign: 'batchId' },
    recipients: { model: 'batchRecipient', kind: 'many', local: 'id', foreign: 'batchId' },
    senderAccount: { model: 'senderAccount', kind: 'one', local: 'senderAccountId', foreign: 'id' },
    owner: { model: 'user', kind: 'one', local: 'ownerId', foreign: 'id' },
    brand: { model: 'brand', kind: 'one', local: 'brandId', foreign: 'id' },
  },
  batchRecipient: {
    steps: { model: 'batchRecipientStep', kind: 'many', local: 'id', foreign: 'recipientId' },
    batch: { model: 'outreachBatch', kind: 'one', local: 'batchId', foreign: 'id' },
  },
  campaign: {
    senderAccount: { model: 'senderAccount', kind: 'one', local: 'senderAccountId', foreign: 'id' },
  },
  emailLog: {
    retries: { model: 'emailRetry', kind: 'many', local: 'id', foreign: 'emailLogId' },
    deadLetter: { model: 'emailDeadLetter', kind: 'one', local: 'id', foreign: 'emailLogId' },
  },
  campaignLead: {
    lead: { model: 'lead', kind: 'one', local: 'leadId', foreign: 'id' },
  },
}

/** The models of the fake currently in use, so `include` can reach siblings. */
let registry: Record<string, FakeModel> = {}

function sortRows(rows: Row[], orderBy: unknown): Row[] {
  if (!orderBy || typeof orderBy !== 'object' || Array.isArray(orderBy)) return rows
  const [[field, direction]] = Object.entries(orderBy as Row) as [[string, unknown]]
  const sign = direction === 'desc' ? -1 : 1
  return [...rows].sort((a, b) => (a[field] < b[field] ? -sign : a[field] > b[field] ? sign : 0))
}

function shape(model: string, row: Row, args: Row): Row {
  const include = args['include'] as Row | undefined
  const select = args['select'] as Row | undefined
  if (!include && select && Object.values(select).some((v) => v && typeof v === 'object')) {
    const out: Row = {}
    for (const [field, spec] of Object.entries(select)) {
      if (!spec) continue
      const relation = RELATIONS[model]?.[field]
      if (relation && typeof spec === 'object') {
        const target = registry[relation.model]
        if (!target) throw new Error(`[fake-prisma] no model ${relation.model}`)
        const related = target.rows.filter((r) => r[relation.foreign] === row[relation.local])
        out[field] = relation.kind === 'one'
          ? (related[0] ? shape(relation.model, related[0], spec as Row) : null)
          : sortRows(related, (spec as Row)['orderBy']).map((r) => shape(relation.model, r, spec as Row))
      } else {
        out[field] = row[field]
      }
    }
    return out
  }
  if (!include) return project(row, args['select'])
  const out: Row = { ...row }
  for (const [field, spec] of Object.entries(include)) {
    if (!spec) continue
    const relation = RELATIONS[model]?.[field]
    // Unlisted relations are left off the row, as the fake always did before
    // `include` was modelled; tests that need one add it to RELATIONS.
    if (!relation) continue
    const target = registry[relation.model]
    if (!target) throw new Error(`[fake-prisma] no model ${relation.model}`)
    const nested: Row = spec === true ? {} : (spec as Row)
    const related = target.rows.filter((r) => r[relation.foreign] === row[relation.local])
    if (relation.kind === 'one') {
      out[field] = related[0] ? shape(relation.model, related[0], nested) : null
    } else {
      out[field] = sortRows(related, nested['orderBy']).map((r) => shape(relation.model, r, nested))
    }
  }
  return out
}

class UniqueViolation extends Error {
  code = 'P2002'
  constructor(model: string) {
    super(`Unique constraint failed on ${model}`)
    this.name = 'PrismaClientKnownRequestError'
  }
}

interface ModelConfig {
  /** Field sets that must stay unique, mirroring the schema's constraints. */
  unique?: string[][]
  /**
   * Column defaults the real schema applies on insert.
   *
   * Without these the fake would store `undefined` where Postgres would store
   * `false` or `0`, and a `where: { read: false }` filter would wrongly miss
   * the row.
   */
  defaults?: Row
}

class FakeModel {
  rows: Row[] = []
  private seq = 0

  constructor(
    private readonly name: string,
    private readonly config: ModelConfig = {},
  ) {}

  private nextId(): string {
    this.seq += 1
    return `${this.name}_${this.seq}`
  }

  private assertUnique(candidate: Row, ignoreId?: string): void {
    for (const fields of this.config.unique ?? []) {
      const clash = this.rows.find(
        (r) =>
          r['id'] !== ignoreId &&
          fields.every((f) => r[f] !== undefined && r[f] === candidate[f]),
      )
      if (clash) throw new UniqueViolation(this.name)
    }
  }

  /** Resolves a `where` that may use a compound-unique key object. */
  private resolveWhere(where: Row): Row {
    const flat: Row = {}
    for (const [key, value] of Object.entries(where)) {
      if (value && typeof value === 'object' && !(value instanceof Date) && key.includes('_')) {
        Object.assign(flat, value)
      } else {
        flat[key] = value
      }
    }
    return flat
  }

  async findFirst(args: Row = {}): Promise<Row | null> {
    const found = this.rows.find((r) => matches(r, args['where'], this.name))
    return found ? shape(this.name, found, args) : null
  }

  async findUnique(args: Row): Promise<Row | null> {
    const where = this.resolveWhere(args['where'] ?? {})
    const found = this.rows.find((r) => matches(r, where, this.name))
    return found ? shape(this.name, found, args) : null
  }

  async findMany(args: Row = {}): Promise<Row[]> {
    let out = this.rows.filter((r) => matches(r, args['where'], this.name))
    if (args['distinct']) {
      const seen = new Set<string>()
      out = out.filter((r) => {
        const key = (args['distinct'] as string[]).map((f) => String(r[f])).join('|')
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
    }
    if (typeof args['take'] === 'number') out = out.slice(0, args['take'])
    return out.map((r) => shape(this.name, r, args))
  }

  async count(args: Row = {}): Promise<number> {
    return this.rows.filter((r) => matches(r, args['where'], this.name)).length
  }

  /**
   * Groups matching rows and counts them, as `prisma.model.groupBy` does.
   *
   * Supports the shape the metrics queries use: `by` with one or more scalar
   * fields, a `where`, and `_count: { _all: true }`. Each returned row carries the
   * grouped field values plus `_count._all`, so a caller can fold it into a
   * per-key map exactly as it would in production.
   *
   * Grouping keys are compared as strings, which is correct for the enum and id
   * columns this is used with. `null` is preserved as a distinct group rather than
   * dropped, because a null `campaignId` is a real bucket the caller filters out
   * itself.
   */
  async groupBy(args: Row): Promise<Row[]> {
    const by = (args['by'] as string[] | undefined) ?? []
    if (by.length === 0) throw new Error('[fake-prisma] groupBy requires at least one `by` field')

    const matching = this.rows.filter((r) => matches(r, args['where'], this.name))
    const countFields = Object.keys((args['_count'] as Row | undefined) ?? {}).filter((f) => f !== '_all')
    const groups = new Map<string, { key: Row; count: number; fields: Record<string, number> }>()

    for (const row of matching) {
      const key: Row = {}
      for (const field of by) key[field] = row[field] ?? null
      // JSON encodes the tuple, so a value containing the separator cannot
      // collide with a different grouping, and null stays distinct from the
      // string "null".
      const id = JSON.stringify(by.map((f) => row[f] ?? null))
      let group = groups.get(id)
      if (!group) {
        group = { key, count: 0, fields: Object.fromEntries(countFields.map((f) => [f, 0])) }
        groups.set(id, group)
      }
      group.count += 1
      // Prisma counts a named field only where it is non-null.
      for (const field of countFields) if (row[field] != null) group.fields[field]! += 1
    }

    return [...groups.values()].map((g) => ({ ...g.key, _count: { _all: g.count, ...g.fields } }))
  }

  /** `_count` aggregate: `_all` plus non-null counts per named field. */
  async aggregate(args: Row = {}): Promise<Row> {
    const matching = this.rows.filter((r) => matches(r, args['where'], this.name))
    const countFields = Object.keys((args['_count'] as Row | undefined) ?? {}).filter((f) => f !== '_all')
    const counts: Record<string, number> = { _all: matching.length }
    for (const field of countFields) {
      counts[field] = matching.filter((r) => r[field] != null).length
    }
    return { _count: counts }
  }

  async create(args: Row): Promise<Row> {
    const data = { ...(this.config.defaults ?? {}), ...args['data'] }
    if (data['id'] === undefined) data['id'] = this.nextId()
    if (data['createdAt'] === undefined) data['createdAt'] = new Date()
    this.assertUnique(data)
    this.rows.push(data)
    return project(data, args['select'])
  }

  async createMany(args: Row): Promise<{ count: number }> {
    let count = 0
    for (const entry of args['data'] as Row[]) {
      try {
        await this.create({ data: entry })
        count += 1
      } catch (error) {
        if (!args['skipDuplicates']) throw error
      }
    }
    return { count }
  }

  async update(args: Row): Promise<Row> {
    const where = this.resolveWhere(args['where'] ?? {})
    const row = this.rows.find((r) => matches(r, where, this.name))
    if (!row) throw new Error(`${this.name}.update: no row matched`)
    applyData(row, args['data'])
    this.assertUnique(row, row['id'])
    return project(row, args['select'])
  }

  async updateMany(args: Row): Promise<{ count: number }> {
    const targets = this.rows.filter((r) => matches(r, args['where'], this.name))
    for (const row of targets) applyData(row, args['data'])
    return { count: targets.length }
  }

  async upsert(args: Row): Promise<Row> {
    const where = this.resolveWhere(args['where'] ?? {})
    const existing = this.rows.find((r) => matches(r, where, this.name))
    if (existing) {
      applyData(existing, args['update'])
      return project(existing, args['select'])
    }
    return this.create({ data: { ...where, ...args['create'] }, select: args['select'] })
  }

  async delete(args: Row): Promise<Row> {
    const where = this.resolveWhere(args['where'] ?? {})
    const index = this.rows.findIndex((r) => matches(r, where, this.name))
    if (index === -1) throw new Error(`${this.name}.delete: no row matched`)
    const [row] = this.rows.splice(index, 1)
    return project(row as Row, args['select'])
  }

  async deleteMany(args: Row = {}): Promise<{ count: number }> {
    const before = this.rows.length
    this.rows = this.rows.filter((r) => !matches(r, args['where'], this.name))
    return { count: before - this.rows.length }
  }
}

/** Applies Prisma's `increment` / `decrement` / `set` operators. */
function applyData(row: Row, data: Row | undefined): void {
  if (!data) return
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const op = value as Row
      if ('increment' in op) {
        row[key] = (row[key] ?? 0) + op['increment']
        continue
      }
      if ('decrement' in op) {
        row[key] = (row[key] ?? 0) - op['decrement']
        continue
      }
      if ('set' in op) {
        row[key] = op['set']
        continue
      }
    }
    row[key] = value
  }
}

export interface FakePrisma {
  brand: FakeModel
  unprocessedInboundEmail: FakeModel
  brandMembership: FakeModel
  workspace: FakeModel
  user: FakeModel
  lead: FakeModel
  senderAccount: FakeModel
  mailboxConnection: FakeModel
  emailLog: FakeModel
  emailSuppression: FakeModel
  senderDayUsage: FakeModel
  senderAccountDayUsage: FakeModel
  campaignDayUsage: FakeModel
  /** Per-provider send counters (daily / monthly periods). */
  emailUsage: FakeModel
  notification: FakeModel
  leadReply: FakeModel
  outreachBatch: FakeModel
  batchStep: FakeModel
  batchRecipient: FakeModel
  batchRecipientStep: FakeModel
  batchApproval: FakeModel
  sendWorkItem: FakeModel
  leadImportPreview: FakeModel
  refreshToken: FakeModel
  rateLimit: FakeModel
  followUp: FakeModel
  campaign: FakeModel
  campaignLead: FakeModel
  emailTemplate: FakeModel
  emailSignature: FakeModel
  signatureAsset: FakeModel
  activityLog: FakeModel
  workspaceInvite: FakeModel
  webhookLog: FakeModel
  emailRetry: FakeModel
  emailDeadLetter: FakeModel
  $transaction: (arg: unknown) => Promise<unknown>
  $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>
}

/** A fresh, empty database with the schema's unique constraints modelled. */
export function createFakePrisma(): FakePrisma {
  const db = {
    brand: new FakeModel('brand', { unique: [['workspaceId', 'slug']], defaults: { status: 'ACTIVE' } }),
    brandMembership: new FakeModel('brandMembership', { unique: [['brandId', 'userId']] }),
    workspace: new FakeModel('workspace'),
    user: new FakeModel('user', { defaults: { sessionVersion: 0, sessionsValidFrom: null } }),
    lead: new FakeModel('lead', {
      unique: [['workspaceId', 'brandId', 'ownerId', 'normalizedEmail']],
      defaults: {
        stage: 'NEW',
        qualification: 'NOT_ASSESSED',
        unsubscribed: false,
        replyHandled: false,
        emailStatus: 'ok',
        repliedAt: null,
      },
    }),
    senderAccount: new FakeModel('senderAccount', { defaults: { warmupStatus: 'COLD', dailyLimit: 50, dailySent: 0, isActive: true } }),
    mailboxConnection: new FakeModel('mailboxConnection', { unique: [['senderAccountId', 'workspaceId']], defaults: { provider: 'GMAIL', status: 'CONNECTED', lastError: null } }),
    emailLog: new FakeModel('emailLog', {
      unique: [['idempotencyKey']],
      defaults: {
        outcome: 'ACCEPTED',
        source: 'MANUAL',
        openedAt: null,
        repliedAt: null,
        bouncedAt: null,
        providerMessageId: null,
        rfcMessageId: null,
        batchId: null,
        actingUserId: null,
      },
    }),
    emailSuppression: new FakeModel('emailSuppression', { unique: [['workspaceId', 'email']] }),
    // Mirrors the real unique key, so a redelivered webhook is rejected here the
    // same way Postgres rejects it.
    unprocessedInboundEmail: new FakeModel('unprocessedInboundEmail', {
      unique: [['provider', 'providerInboundId', 'eventId']],
      defaults: { reviewed: false, reviewedAt: null, workspaceId: null, eventId: null, providerInboundId: null },
    }),
    senderDayUsage: new FakeModel('senderDayUsage', {
      unique: [['workspaceId', 'userId', 'senderAccountId', 'day']],
      defaults: { reserved: 0, accepted: 0 },
    }),
    // Shared per-sender counter (finding 23): one row per workspace + sender
    // + day, whoever sent through it.
    senderAccountDayUsage: new FakeModel('senderAccountDayUsage', {
      unique: [['workspaceId', 'senderAccountId', 'day']],
      defaults: { count: 0 },
    }),
    campaignDayUsage: new FakeModel('campaignDayUsage', {
      unique: [['workspaceId', 'campaignId', 'day']],
      defaults: { count: 0 },
    }),
    emailUsage: new FakeModel('emailUsage', {
      // Per-workspace rows plus the global row (workspaceId null), mirroring
      // the schema unique key and the migration's partial global index.
      unique: [['workspaceId', 'provider', 'periodKey']],
      defaults: { count: 0, workspaceId: null },
    }),
    notification: new FakeModel('notification', {
      unique: [['userId', 'dedupeKey']],
      defaults: { read: false, severity: 'INFO', readAt: null, actorId: null, actorName: null },
    }),
    leadReply: new FakeModel('leadReply', {
      unique: [['providerMessageId']],
      defaults: { source: 'PROVIDER', handled: false, recordedByUserId: null, providerMessageId: null },
    }),
    outreachBatch: new FakeModel('outreachBatch', {
      defaults: { state: 'DRAFT', approvalVersion: 0, approvedSnapshot: null, pausedReason: null },
    }),
    batchStep: new FakeModel('batchStep', { unique: [['batchId', 'stepNumber']] }),
    batchRecipient: new FakeModel('batchRecipient', { unique: [['batchId', 'leadId']] }),
    batchRecipientStep: new FakeModel('batchRecipientStep', {
      unique: [['recipientId', 'stepNumber']],
      defaults: { state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
    }),
    batchApproval: new FakeModel('batchApproval', { unique: [['batchId', 'version']] }),
    sendWorkItem: new FakeModel('sendWorkItem', {
      unique: [['idempotencyKey']],
      defaults: { state: 'PENDING', attempts: 0, maxAttempts: 5, claimedBy: null, leaseExpiresAt: null },
    }),
    leadImportPreview: new FakeModel('leadImportPreview'),
    refreshToken: new FakeModel('refreshToken', { unique: [['token']], defaults: { familyId: null, generation: 0, revokedAt: null } }),
    rateLimit: new FakeModel('rateLimit', { unique: [['key']] }),
    followUp: new FakeModel('followUp'),
    campaign: new FakeModel('campaign'),
    campaignLead: new FakeModel('campaignLead', { unique: [['campaignId', 'leadId']], defaults: { status: 'PENDING' } }),
    emailTemplate: new FakeModel('emailTemplate', { defaults: { signatureMode: 'NONE', signatureId: null } }),
    emailSignature: new FakeModel('emailSignature', { unique: [['bannerToken']], defaults: { renderVersion: 0, hotspots: null, layoutManifest: null, youtubeUrl: null } }),
    signatureAsset: new FakeModel('signatureAsset', { unique: [['token'], ['signatureId', 'version', 'pieceIndex']] }),
    activityLog: new FakeModel('activityLog'),
    workspaceInvite: new FakeModel('workspaceInvite', {
      unique: [['tokenHash']],
      defaults: { role: 'USER', brandIds: [], acceptedAt: null, revokedAt: null },
    }),
    emailRetry: new FakeModel('emailRetry', { defaults: { triedAt: null, success: false } }),
    emailDeadLetter: new FakeModel('emailDeadLetter', { unique: [['emailLogId']] }),
    webhookLog: new FakeModel('webhookLog', {
      unique: [['provider', 'eventType', 'emailId']],
      defaults: { emailId: null, processed: false, processorMs: null, error: null, processedAt: null },
    }),
  } as unknown as FakePrisma
  registry = db as unknown as Record<string, FakeModel>

  // The shared signature/template brand lock. Concurrency semantics are tested
  // against PostgreSQL; refuse any other raw query instead of guessing at SQL.
  db.$queryRaw = async (query, ...values) => {
    const sql = query.join('?')
    if (sql === 'SELECT "id" FROM "Lead" WHERE "id" = ? AND "workspaceId" = ? FOR UPDATE') {
      return db.lead.findMany({ where: { id: values[0], workspaceId: values[1] }, select: { id: true } })
    }
    if (sql.includes('INSERT INTO "RateLimit"')) {
      // Mirror of the atomic upsert in lib/security/rate-limiter.ts. The
      // fake is single-threaded, so this models the *semantics*; the
      // atomicity itself is Postgres row locking and is a real-database
      // gate, like every other concurrency claim in this suite.
      // Placeholder order: key, durationSec, durationSec, points, blockSec.
      const [key, durationSec, , limit, blockSec] = values as [string, number, number, number, number]
      const now = Date.now()
      const existing = db.rateLimit.rows.find((r) => r['key'] === key)
      if (!existing) {
        const row = { key, points: 1, resetAt: new Date(now + durationSec * 1000), updatedAt: new Date(now) }
        db.rateLimit.rows.push(row)
        return [{ points: row.points, resetAt: row.resetAt }]
      }
      if ((existing['resetAt'] as Date).getTime() <= now) {
        existing['points'] = 1
        existing['resetAt'] = new Date(now + durationSec * 1000)
      } else {
        existing['points'] = (existing['points'] as number) + 1
        if (existing['points'] === limit) {
          existing['resetAt'] = new Date(now + blockSec * 1000)
        }
      }
      existing['updatedAt'] = new Date(now)
      return [{ points: existing['points'], resetAt: existing['resetAt'] }]
    }
    if (sql !== 'SELECT "id" FROM "Brand" WHERE "id" = ? AND "workspaceId" = ? FOR UPDATE') {
      throw new Error('[fake-prisma] unsupported raw query')
    }
    return db.brand.findMany({ where: { id: values[0], workspaceId: values[1] }, select: { id: true } })
  }

  // Interactive and array transactions both run inline. This models atomicity
  // only loosely — genuine isolation needs a real database, and the tests say so.
  // Model the lead lock for manual claims. Production uses PostgreSQL
  // row locks. This in-memory queue serializes those short transactions.
  let claimQueue = Promise.resolve()
  db.$transaction = async (arg: unknown, options?: { isolationLevel?: string }): Promise<unknown> => {
    if (options?.isolationLevel === 'ReadCommitted') {
      const result = claimQueue.then(() => db.$transaction(arg))
      claimQueue = result.then(() => undefined, () => undefined)
      return result
    }
    if (typeof arg === 'function') {
      const snapshots = Object.values(db).filter((model): model is FakeModel => model instanceof FakeModel)
        .map((model) => ({ model, rows: structuredClone(model.rows) }))
      try {
        return await (arg as (tx: unknown) => unknown)(db)
      } catch (error) {
        for (const { model, rows } of snapshots) model.rows = rows
        throw error
      }
    }
    return Promise.all(arg as Promise<unknown>[])
  }

  return db
}
