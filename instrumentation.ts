export async function register() {
  // Skip during `next build` — static-generation workers call register() with
  // NEXT_RUNTIME='nodejs', but secrets aren't available at build time.
  // validateEnv() and job schedulers should only run on the live server.
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const { validateEnv } = await import('./lib/config/validateEnv')
    validateEnv()

    const { initializeJobs } = await import('./lib/jobs/init')
    await initializeJobs()
  }
}
