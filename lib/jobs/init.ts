/**
 * Background jobs are no longer started in-process.
 *
 * Vercel serverless has no persistent process for node-cron to live in, so
 * every job is triggered externally by Supabase pg_cron calling
 * POST /api/cron/run with the job name (see lib/jobs/registry.ts and
 * JOB_SCHEDULE in lib/jobs/schedule.ts). This stays as a log-only no-op so
 * startup wiring does not need to change again if a long-lived worker
 * process is ever introduced.
 */
export async function initializeJobs(): Promise<void> {
  console.log('[jobs] External cron triggers all jobs via /api/cron/run; nothing to start in-process')
}
