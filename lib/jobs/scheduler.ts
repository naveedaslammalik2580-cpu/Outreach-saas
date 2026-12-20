/**
 * In-process scheduling is retired.
 *
 * Production runs on Vercel, which has no long-lived process, so node-cron
 * timers registered here never fired — four of the five jobs silently never
 * ran. All five jobs are now triggered externally: Supabase pg_cron POSTs
 * to /api/cron/run with { "job": "<name>" } on each job's interval (see
 * JOB_SCHEDULE in schedule.ts), and lib/jobs/registry.ts dispatches.
 *
 * startScheduler stays as a no-op so any stale import keeps working and
 * logs why nothing was registered, instead of failing at startup.
 */
export function startScheduler(): void {
  console.log(
    '[scheduler] In-process cron is disabled — jobs are triggered externally via POST /api/cron/run (Supabase pg_cron)',
  )
}
