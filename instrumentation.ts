export async function register() {
  // Skip during `next build` — static-generation workers call register() with
  // NEXT_RUNTIME='nodejs', but secrets aren't available at build time.
  // Only validate the live server. Jobs are triggered externally.
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const { validateEnv } = await import('./lib/config/validateEnv')
    validateEnv()
  }
}
