/**
 * The cron schedule, as data.
 *
 * Kept import-free so the jobs status endpoint can list the schedule
 * without pulling every job (and the sending pipeline behind them) into
 * its bundle. `scheduler.ts` pairs each name with its job function.
 */
export const JOB_SCHEDULE = [
  // Legacy send-campaigns was removed when Campaigns retired (2026-12-20);
  // the offset is kept so the existing pg_cron schedule needs no change.
  { name: 'sequence-worker', schedule: '2-59/5 * * * *' },
  { name: 'warmup-checker', schedule: '0 * * * *' },
  { name: 'reset-daily-limits', schedule: '5 * * * *' },
  { name: 'retry-emails', schedule: '*/15 * * * *' },
] as const

export type JobName = (typeof JOB_SCHEDULE)[number]['name']
