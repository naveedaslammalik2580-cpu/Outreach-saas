/**
 * The cron schedule, as data.
 *
 * Kept import-free so the jobs status endpoint can list the schedule
 * without pulling every job (and the sending pipeline behind them) into
 * its bundle. `scheduler.ts` pairs each name with its job function.
 */
export const JOB_SCHEDULE = [
  // Keep the sequence worker offset aligned with external cron schedules.
  { name: 'sequence-worker', schedule: '2-59/5 * * * *' },
  { name: 'warmup-checker', schedule: '0 * * * *' },
  { name: 'reset-daily-limits', schedule: '5 * * * *' },
  { name: 'retry-emails', schedule: '*/15 * * * *' },
] as const

export type JobName = (typeof JOB_SCHEDULE)[number]['name']
