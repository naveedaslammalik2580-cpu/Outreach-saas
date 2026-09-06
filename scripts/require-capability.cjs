/**
 * Fail-closed preflight for package scripts that can access external systems.
 * Usage: node scripts/require-capability.cjs ENVIRONMENT_FLAG
 */

const flag = process.argv[2]

if (!flag || process.env[flag] !== 'true') {
  console.error(
    `[safety] ${flag || 'Required capability'} is disabled; refusing external operation.`,
  )
  process.exit(1)
}
