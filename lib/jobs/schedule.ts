/**
 * The cron schedule, as data.
 *
 * Kept import-free so the jobs status endpoint can list the schedule
 * without pulling every job (and the sending pipeline behind them) into
 * its bundle. `scheduler.ts` pairs each name with its job function.
 */
export const JOB_SCHEDULE = [
  { name: 'send-campaigns', schedule: '*/5 * * * *' },
  // Offset two minutes from send-campaigns so the two sending jobs do not
  // start in the same minute and race each other's sender-quota checks.
  { name: 'sequence-worker', schedule: '2-59/5 * * * *' },
  { name: 'warmup-checker', schedule: '0 * * * *' },
  { name: 'reset-daily-limits', schedule: '5 * * * *' },
  { name: 'retry-emails', schedule: '*/15 * * * *' },
] as const

export type JobName = (typeof JOB_SCHEDULE)[number]['name']
