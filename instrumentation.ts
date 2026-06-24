export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // C-05: validate all required environment variables at startup.
    // validateEnv() throws in production if any required variable is missing,
    // so a misconfigured deployment fails fast at boot instead of mid-request.
    const { validateEnv } = await import('./lib/config/validateEnv')
    validateEnv()

    const { initializeJobs } = await import('./lib/jobs/init')
    initializeJobs()
  }
}
