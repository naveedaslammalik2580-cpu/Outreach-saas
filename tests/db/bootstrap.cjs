/**
 * Bootstrap for the Phase 8B real-database suites.
 *
 * Three jobs:
 *   1. Resolve the "@/..." alias onto the compiled output, as the unit suite does.
 *   2. Load .env so the four connection variables are available.
 *   3. Enable DATABASE_OPERATIONS_ENABLED for THIS PROCESS ONLY.
 *
 * On (3): `lib/db/client.ts` refuses every query while that control is off, which
 * is the correct production posture and is why it stays `false` in `.env`. These
 * suites exist to exercise real queries, so the control is enabled in the test
 * process's own environment and nowhere else. `.env` is never written, and the
 * override dies with the process.
 *
 * Email delivery, background jobs and seeding are deliberately NOT enabled here.
 * The suites assert that jobs stay disabled, and no provider is ever contacted.
 */
const path = require('path')
const Module = require('module')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const BUILD_ROOT = path.join(REPO_ROOT, '.test-build')

const originalResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    request = path.join(BUILD_ROOT, request.slice(2))
  }
  return originalResolve.call(this, request, ...rest)
}

try {
  require(path.join(REPO_ROOT, 'node_modules/dotenv')).config({
    path: path.join(REPO_ROOT, '.env'),
  })
} catch {
  // No dotenv or no .env — the process environment is then authoritative.
}

// Process-scoped only. See the note above.
process.env.DATABASE_OPERATIONS_ENABLED = 'true'

// These must stay off. Assert rather than assume, so a stray export cannot turn
// a database test into a send.
for (const mustBeOff of ['EMAIL_DELIVERY_ENABLED', 'BACKGROUND_JOBS_ENABLED', 'ALLOW_DATABASE_SEED']) {
  if (process.env[mustBeOff] === 'true') {
    throw new Error(`[db-tests] Refusing to run: ${mustBeOff} is enabled.`)
  }
}
