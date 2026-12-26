/**
 * The two-client boundary.
 *
 * Phase 8A found `WORKER_DATABASE_URL` validated but unused: every job reached
 * the database through the `DATABASE_URL` singleton, so jobs ran as
 * `outreach_app` and the narrow worker grants protected nothing. These tests pin
 * the three properties that fix has to keep:
 *
 *   1. The worker connection fails closed — absent, unparseable or wrong-role
 *      configuration throws, and never falls back to `DATABASE_URL`.
 *   2. Identity is ambient and correctly scoped: worker inside a job, application
 *      everywhere else, and it unwinds on failure.
 *   3. Request-time modules do not import the worker client.
 *
 * Every URL here is fabricated and unroutable, and no test opens a connection.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import {
  assertWorkerConnectionConfigured,
  WorkerDatabaseConfigError,
} from '@/lib/db/workerClient'
import {
  currentDatabaseIdentity,
  currentDatabaseContextReason,
  runAsWorker,
  runAsApplication,
} from '@/lib/db/context'

const FAKE = (role: string) =>
  `postgresql://${role}.fakeref:fakepw@fake.example.invalid:6543/postgres?pgbouncer=true&sslmode=require`

// ── 1. Fail-closed configuration ────────────────────────────────────────────

test('a missing worker URL is refused, with no fallback to DATABASE_URL', () => {
  assert.throws(
    () =>
      assertWorkerConnectionConfigured({
        DATABASE_URL: FAKE('outreach_app'),
      }),
    (e: unknown) => {
      assert.ok(e instanceof WorkerDatabaseConfigError)
      assert.match(e.message, /WORKER_DATABASE_URL is not set/)
      // The point of the test: it must say it will NOT fall back.
      assert.match(e.message, /will not fall back to DATABASE_URL/)
      return true
    },
  )
})

test('a worker URL pointing at the application role is refused', () => {
  assert.throws(
    () =>
      assertWorkerConnectionConfigured({
        WORKER_DATABASE_URL: FAKE('outreach_app'),
      }),
    /authenticates as "outreach_app", not the restricted "outreach_worker" role/,
  )
})

test('a worker URL pointing at the schema owner is refused', () => {
  assert.throws(
    () =>
      assertWorkerConnectionConfigured({
        WORKER_DATABASE_URL: FAKE('postgres'),
      }),
    /authenticates as "postgres"/,
  )
})

test('an unparseable worker URL is refused rather than guessed', () => {
  assert.throws(
    () =>
      assertWorkerConnectionConfigured({
        WORKER_DATABASE_URL: 'not a url at all',
      }),
    /could not be parsed/,
  )
})

test('the correct worker role is accepted', () => {
  assert.doesNotThrow(() =>
    assertWorkerConnectionConfigured({
      WORKER_DATABASE_URL: FAKE('outreach_worker'),
    }),
  )
})

test('no configuration error leaks a password, host or URL', () => {
  const cases = [
    {},
    { WORKER_DATABASE_URL: FAKE('outreach_app') },
    { WORKER_DATABASE_URL: FAKE('postgres') },
    { WORKER_DATABASE_URL: 'not a url at all' },
  ]

  for (const env of cases) {
    try {
      assertWorkerConnectionConfigured(env)
    } catch (e) {
      const message = (e as Error).message
      assert.doesNotMatch(message, /fakepw/)
      assert.doesNotMatch(message, /fake\.example\.invalid/)
      assert.doesNotMatch(message, /postgresql:\/\//)
      assert.doesNotMatch(message, /6543/)
    }
  }
})

// ── 2. Ambient identity ─────────────────────────────────────────────────────

test('the default identity is the application, not the worker', () => {
  assert.equal(currentDatabaseIdentity(), 'application')
  assert.equal(currentDatabaseContextReason(), null)
})

test('a worker context applies inside and does not escape', async () => {
  const inside = await runAsWorker('job:test', async () => {
    // Survives an await boundary, which is the whole point of using
    // AsyncLocalStorage rather than a module-level flag.
    await Promise.resolve()
    return currentDatabaseIdentity()
  })

  assert.equal(inside, 'worker')
  assert.equal(currentDatabaseIdentity(), 'application')
})

test('worker identity unwinds when a job throws', async () => {
  await assert.rejects(
    runAsWorker('job:failing', async () => {
      assert.equal(currentDatabaseIdentity(), 'worker')
      throw new Error('job blew up')
    }),
    /job blew up/,
  )

  // A crashed job must not leave later work on this process as the worker.
  assert.equal(currentDatabaseIdentity(), 'application')
})

test('concurrent work keeps its own identity', async () => {
  const seen: string[] = []

  await Promise.all([
    runAsWorker('job:a', async () => {
      await new Promise((r) => setTimeout(r, 5))
      seen.push(`worker:${currentDatabaseIdentity()}`)
    }),
    (async () => {
      await new Promise((r) => setTimeout(r, 1))
      seen.push(`request:${currentDatabaseIdentity()}`)
    })(),
  ])

  assert.ok(seen.includes('request:application'), `got ${seen.join(', ')}`)
  assert.ok(seen.includes('worker:worker'), `got ${seen.join(', ')}`)
})

test('a nested application context overrides worker identity locally', async () => {
  const observed = await runAsWorker('job:nested', async () => {
    const outer = currentDatabaseIdentity()
    const inner = await runAsApplication('needs-app-rights', async () =>
      currentDatabaseIdentity(),
    )
    const afterInner = currentDatabaseIdentity()
    return { outer, inner, afterInner }
  })

  assert.deepEqual(observed, {
    outer: 'worker',
    inner: 'application',
    afterInner: 'worker',
  })
})

test('the context reason is a label, never a credential', async () => {
  const reason = await runAsWorker('job:sequence-worker', async () =>
    currentDatabaseContextReason(),
  )
  assert.equal(reason, 'job:sequence-worker')
})

// ── 3. Import boundary ──────────────────────────────────────────────────────

/**
 * The repository root, not the compiled test's own directory.
 *
 * `tsconfig.test.json` emits into `.test-build/`, so `__dirname` at runtime is
 * `.test-build/tests/unit`. These tests read the *source* tree, so they resolve
 * from the working directory the suite is launched in — the repo root — and
 * assert that assumption immediately below.
 */
const REPO_ROOT = process.cwd()

test('the boundary tests are reading the real source tree', () => {
  // If this fails, every scan below would vacuously pass on an empty directory.
  assert.ok(
    statSync(path.join(REPO_ROOT, 'lib', 'jobs', 'runner.ts')).isFile(),
    `expected lib/jobs/runner.ts under ${REPO_ROOT}`,
  )
  assert.ok(statSync(path.join(REPO_ROOT, 'app')).isDirectory())
})

/**
 * Every module the worker client must not reach from a request path.
 *
 * Two routes are the deliberate exceptions: `app/api/jobs/run/route.ts` is the
 * admin-only manual job trigger, and `app/api/cron/run/route.ts` is the
 * CRON_SECRET bearer trigger for external schedulers (Supabase pg_cron),
 * since Vercel has no long-lived process for node-cron. Both are guarded by
 * `isBackgroundJobsEnabled()` before any job runs, and invoking job code is
 * their entire purpose. They are allowlisted by name so that any *other*
 * route importing the worker client fails this test rather than passing
 * silently.
 */
const JOB_TRIGGER_ALLOWLIST = new Set([
  path.join('app', 'api', 'jobs', 'run', 'route.ts'),
  path.join('app', 'api', 'cron', 'run', 'route.ts'),
  // Admin manual retry trigger: goes through the job lock like cron.
  path.join('app', 'api', 'retries', 'run', 'route.ts'),
])

function sourceFilesUnder(dir: string): string[] {
  const absolute = path.join(REPO_ROOT, dir)
  // Scan only directories that exist: there is no middleware/ folder (the
  // middleware is the root middleware.ts, added by requestTimeFiles below),
  // and a missing dir must not ENOENT the whole boundary scan.
  if (!existsSync(absolute)) return []
  const out: string[] = []
  const walk = (current: string) => {
    for (const entry of readdirSync(current)) {
      const full = path.join(current, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (/\.tsx?$/.test(entry)) out.push(full)
    }
  }
  walk(absolute)
  return out
}

/**
 * Request-time source files: app/, components/, and the root middleware.ts
 * (there is no middleware/ directory; its helper lives in lib/auth). The
 * middleware runs on every request at the edge, so it is held to the same
 * boundary as the routes.
 */
function requestTimeFiles(extraDirs: string[] = []): string[] {
  const files = ['app', 'components', ...extraDirs].flatMap(sourceFilesUnder)
  const middleware = path.join(REPO_ROOT, 'middleware.ts')
  if (existsSync(middleware)) files.push(middleware)
  return files
}

/** Direct import/require specifiers in a file. */
function importsOf(file: string): string[] {
  const src = readFileSync(file, 'utf8')
  const specifiers: string[] = []
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) specifiers.push(m[1]!)
  }
  return specifiers
}

test('the import scanner actually works (control case)', () => {
  // A negative result is only trustworthy if the scanner finds a known positive.
  const runner = path.join(REPO_ROOT, 'lib', 'jobs', 'runner.ts')
  const specs = importsOf(runner)
  assert.ok(
    specs.includes('@/lib/db/context'),
    `scanner found no known import in runner.ts; got ${specs.join(', ')}`,
  )
})

test('no request-time module imports the worker client', () => {
  const offenders: string[] = []

  for (const file of requestTimeFiles()) {
    const relative = path.relative(REPO_ROOT, file)
    if (JOB_TRIGGER_ALLOWLIST.has(relative)) continue

    for (const spec of importsOf(file)) {
      if (/(^|\/)lib\/db\/workerClient$/.test(spec) || spec.endsWith('/workerClient')) {
        offenders.push(`${relative} -> ${spec}`)
      }
    }
  }

  assert.deepEqual(offenders, [], `worker client reached from request code:\n${offenders.join('\n')}`)
})

test('no request-time module outside the job trigger imports job modules', () => {
  const offenders: string[] = []

  for (const file of requestTimeFiles()) {
    const relative = path.relative(REPO_ROOT, file)
    if (JOB_TRIGGER_ALLOWLIST.has(relative)) continue

    for (const spec of importsOf(file)) {
      // `types` is a type-only module and `schedule` is import-free data;
      // neither has any runtime or database reach.
      if (/@\/lib\/jobs\/(?!types$|schedule$)/.test(spec)) offenders.push(`${relative} -> ${spec}`)
    }
  }

  assert.deepEqual(offenders, [], `job modules reached from request code:\n${offenders.join('\n')}`)
})

test('only the runner enters worker identity', () => {
  const offenders: string[] = []

  for (const file of requestTimeFiles(['lib'])) {
    const relative = path.relative(REPO_ROOT, file)
    if (relative === path.join('lib', 'db', 'context.ts')) continue
    if (relative === path.join('lib', 'jobs', 'runner.ts')) continue
    if (readFileSync(file, 'utf8').includes('runAsWorker')) offenders.push(relative)
  }

  assert.deepEqual(
    offenders,
    [],
    `worker identity entered outside lib/jobs/runner.ts:\n${offenders.join('\n')}`,
  )
})

test('importing a worker module starts nothing', async () => {
  // Importing the job graph must not construct a worker client, schedule cron,
  // or open a connection. No worker credential is configured in this process, so
  // constructing one would throw — the import succeeding is the assertion.
  const { isWorkerPrismaInitialized } = await import('@/lib/db/workerClient')
  await import('@/lib/jobs/lock')
  await import('@/lib/jobs/runner')

  assert.equal(
    isWorkerPrismaInitialized(),
    false,
    'importing job modules built a worker client',
  )
})
