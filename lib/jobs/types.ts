export type JobResult = {
  jobName: string
  startedAt: Date
  finishedAt: Date
  durationMs: number
  success: boolean
  data?: Record<string, unknown>
  error?: string
}

export type JobContext = {
  workspaceId?: string
  triggeredBy: 'cron' | 'manual' | 'api'
  userId?: string
}

/** Last completed sequence-worker pass, for the jobs status endpoint. */
export type SequenceWorkerLastRun = {
  startedAt: string
  finishedAt: string
  enqueued: number
  claimed: number
  sent: number
  failed: number
  skipped: number
  uncertain: number
  stale: number
  error?: string
}
