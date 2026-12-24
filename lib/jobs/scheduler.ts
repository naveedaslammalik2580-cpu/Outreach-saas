/**
 * In-process scheduling is retired.
 *
 * Each job in JOB_SCHEDULE requires an external trigger. Supabase pg_cron
 * can POST the job name to /api/cron/run on the configured interval.
 * The registry accepts batch sequence work and has no campaign sender.
 *
 * startScheduler stays as a no-op so any stale import keeps working and
 * logs why nothing was registered, instead of failing at startup.
 */
export function startScheduler(): void {
  console.log(
    '[scheduler] In-process cron is disabled — jobs are triggered externally via POST /api/cron/run (Supabase pg_cron)',
  )
}
