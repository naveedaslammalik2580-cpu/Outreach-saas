/**
 * Runs a Prisma migration command against the *migration* connection.
 *
 * Why this exists
 * ---------------
 * Three connections do three different jobs, and they must not be the same
 * credential:
 *
 *   DATABASE_URL            runtime — the restricted `outreach_app` role
 *   MIGRATION_DATABASE_URL  DDL     — the schema owner
 *   WORKER_DATABASE_URL     worker  — the restricted `outreach_worker` role
 *
 * Prisma resolves its migration connection from `directUrl` in
 * `prisma/schema.prisma`, which reads `env("DIRECT_URL")`. That contract is
 * fixed by Prisma, so this wrapper does not change the schema: it copies
 * MIGRATION_DATABASE_URL into DIRECT_URL **for the child process only**, then
 * runs the Prisma command.
 *
 * The result is that MIGRATION_DATABASE_URL is a real, load-bearing variable
 * while DIRECT_URL keeps working exactly as Prisma expects — including for
 * anyone who has not set MIGRATION_DATABASE_URL at all.
 *
 * Nothing here prints a connection string. Failures name variables, not values.
 *
 * Usage:  node scripts/with-migration-url.cjs migrate deploy
 */
const path = require('path')
const { spawnSync } = require('child_process')

const repoRoot = path.resolve(__dirname, '..')

// Load .env exactly as the Prisma CLI would, so behaviour matches.
try {
  require(path.join(repoRoot, 'node_modules/dotenv')).config({
    path: path.join(repoRoot, '.env'),
  })
} catch {
  // dotenv absent or no .env — the process environment is then authoritative.
}

const args = process.argv.slice(2)
if (args.length === 0) {
  console.error('[migration-url] No Prisma command given. Example: migrate deploy')
  process.exit(2)
}

const migrationUrl = process.env.MIGRATION_DATABASE_URL
const directUrl = process.env.DIRECT_URL

if (!migrationUrl && !directUrl) {
  console.error(
    '[migration-url] Neither MIGRATION_DATABASE_URL nor DIRECT_URL is set.\n' +
      '                Migrations need a session-mode connection owned by the schema owner.',
  )
  process.exit(1)
}

const env = { ...process.env }
let source

if (migrationUrl) {
  // MIGRATION_DATABASE_URL wins, and is handed to Prisma through the variable
  // its schema already reads.
  env.DIRECT_URL = migrationUrl
  source = 'MIGRATION_DATABASE_URL'
} else {
  source = 'DIRECT_URL (MIGRATION_DATABASE_URL not set)'
}

/** The role a connection authenticates as. Never returns any other part. */
function roleOf(url) {
  try {
    const username = new URL(url).username
    return username ? decodeURIComponent(username).split('.')[0] : null
  } catch {
    return null
  }
}

const role = roleOf(env.DIRECT_URL)
console.log(`[migration-url] Using ${source}; role=${role ?? 'unreadable'}`)

// Migrations need DDL rights. A restricted runtime role cannot create a table,
// and the failure it produces is obscure — so say so up front.
if (role === 'outreach_app' || role === 'outreach_worker') {
  console.error(
    `[migration-url] ${source} authenticates as the restricted "${role}" role, which has no DDL rights.\n` +
      '                Point MIGRATION_DATABASE_URL at the schema owner instead.',
  )
  process.exit(1)
}

const prismaCli = path.join(repoRoot, 'node_modules/prisma/build/index.js')
const result = spawnSync(process.execPath, [prismaCli, ...args], {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
})

process.exit(result.status ?? 1)
