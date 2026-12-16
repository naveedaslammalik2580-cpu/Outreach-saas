/**
 * One-time: re-run reply matching for inbound mail retained as unmatched.
 *
 *   node --env-file=.env scripts/manual/reprocess-unmatched-inbound.cjs            # dry run, writes nothing
 *   node --env-file=.env scripts/manual/reprocess-unmatched-inbound.cjs --apply    # records matched replies
 *   ... --id=<UnprocessedInboundEmail id> (repeatable) to limit the run
 *
 * Needs DATABASE_OPERATIONS_ENABLED=true and a Resend key that can read received
 * mail (RESEND_INBOUND_API_KEY, or RESEND_API_KEY when that key is not
 * send-only). Sends nothing. Prints row ids, outcomes and EmailLog ids only —
 * never addresses, subjects, bodies or keys.
 *
 * See lib/server/inboundReprocess.ts for what is written per row.
 */
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..', '..')

require('ts-node').register({
  transpileOnly: true,
  project: path.join(ROOT, 'tsconfig.json'),
  compilerOptions: { module: 'commonjs', moduleResolution: 'node' },
})

// tsconfig's "@/*" path alias, which ts-node does not apply by itself.
const originalResolve = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    request = path.join(ROOT, request.slice(2))
  }
  return originalResolve.call(this, request, ...rest)
}

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const ids = args.filter((a) => a.startsWith('--id=')).map((a) => a.slice('--id='.length))

async function main() {
  const { reprocessUnmatchedInbound } = require(path.join(ROOT, 'lib/server/inboundReprocess.ts'))
  const { prisma } = require(path.join(ROOT, 'lib/db/client.ts'))
  try {
    console.log(apply ? 'Mode: APPLY (matched replies will be recorded)' : 'Mode: DRY RUN (nothing is written)')
    const results = await reprocessUnmatchedInbound({ dryRun: !apply, ids: ids.length ? ids : undefined })
    if (!results.length) console.log('No unreviewed unmatched Resend inbound rows.')
    for (const r of results) console.log(r)
    if (results.some((r) => r.outcome === 'fetch-failed')) process.exitCode = 2
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('Reprocess failed:', err instanceof Error ? err.message : err)
  process.exitCode = 1
})
