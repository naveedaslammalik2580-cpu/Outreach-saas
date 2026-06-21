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

export type JobFunction = (ctx: JobContext) => Promise<JobResult>
