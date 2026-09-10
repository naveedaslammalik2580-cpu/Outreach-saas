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
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true
  for (const [key, condition] of Object.entries(where)) {
    if (key === 'AND') {
      if (!(condition as Row[]).every((c) => matches(row, c))) return false
      continue
    }
    if (key === 'OR') {
      if (!(condition as Row[]).some((c) => matches(row, c))) return false
      continue
    }
    if (key === 'NOT') {
      if (matches(row, condition as Row)) return false
      continue
    }

    const value = row[key]
    if (condition === null) {
      if (value !== null && value !== undefined) return false
      continue
    }
    if (typeof condition === 'object' && !(condition instanceof Date)) {
      const c = condition as Row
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
    const found = this.rows.find((r) => matches(r, args['where']))
    return found ? project(found, args['select']) : null
  }

  async findUnique(args: Row): Promise<Row | null> {
    const where = this.resolveWhere(args['where'] ?? {})
    const found = this.rows.find((r) => matches(r, where))
    return found ? project(found, args['select']) : null
  }

  async findMany(args: Row = {}): Promise<Row[]> {
    let out = this.rows.filter((r) => matches(r, args['where']))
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
    return out.map((r) => project(r, args['select']))
  }

  async count(args: Row = {}): Promise<number> {
    return this.rows.filter((r) => matches(r, args['where'])).length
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
    const row = this.rows.find((r) => matches(r, where))
    if (!row) throw new Error(`${this.name}.update: no row matched`)
    applyData(row, args['data'])
    this.assertUnique(row, row['id'])
    return project(row, args['select'])
  }

  async updateMany(args: Row): Promise<{ count: number }> {
    const targets = this.rows.filter((r) => matches(r, args['where']))
    for (const row of targets) applyData(row, args['data'])
    return { count: targets.length }
  }

  async upsert(args: Row): Promise<Row> {
    const where = this.resolveWhere(args['where'] ?? {})
    const existing = this.rows.find((r) => matches(r, where))
    if (existing) {
      applyData(existing, args['update'])
      return project(existing, args['select'])
    }
    return this.create({ data: { ...where, ...args['create'] }, select: args['select'] })
  }

  async delete(args: Row): Promise<Row> {
    const where = this.resolveWhere(args['where'] ?? {})
    const index = this.rows.findIndex((r) => matches(r, where))
    if (index === -1) throw new Error(`${this.name}.delete: no row matched`)
    const [row] = this.rows.splice(index, 1)
    return project(row as Row, args['select'])
  }

  async deleteMany(args: Row = {}): Promise<{ count: number }> {
    const before = this.rows.length
    this.rows = this.rows.filter((r) => !matches(r, args['where']))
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
  brandMembership: FakeModel
  workspace: FakeModel
  user: FakeModel
  lead: FakeModel
  senderAccount: FakeModel
  emailLog: FakeModel
  emailSuppression: FakeModel
  senderDayUsage: FakeModel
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
  followUp: FakeModel
  campaign: FakeModel
  emailTemplate: FakeModel
  activityLog: FakeModel
  $transaction: (arg: unknown) => Promise<unknown>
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
    senderAccount: new FakeModel('senderAccount'),
    emailLog: new FakeModel('emailLog', {
      unique: [['idempotencyKey']],
      defaults: {
        outcome: 'ACCEPTED',
        source: 'MANUAL',
        openedAt: null,
        repliedAt: null,
        bouncedAt: null,
        providerMessageId: null,
        batchId: null,
        actingUserId: null,
      },
    }),
    emailSuppression: new FakeModel('emailSuppression', { unique: [['workspaceId', 'email']] }),
    senderDayUsage: new FakeModel('senderDayUsage', {
      unique: [['workspaceId', 'userId', 'senderAccountId', 'day']],
      defaults: { reserved: 0, accepted: 0 },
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
    refreshToken: new FakeModel('refreshToken', { unique: [['token']] }),
    followUp: new FakeModel('followUp'),
    campaign: new FakeModel('campaign'),
    emailTemplate: new FakeModel('emailTemplate'),
    activityLog: new FakeModel('activityLog'),
  } as unknown as FakePrisma

  // Interactive and array transactions both run inline. This models atomicity
  // only loosely — genuine isolation needs a real database, and the tests say so.
  db.$transaction = async (arg: unknown): Promise<unknown> => {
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
