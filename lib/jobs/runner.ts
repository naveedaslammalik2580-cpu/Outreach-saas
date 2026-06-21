import type { JobResult, JobContext } from './types'

export async function runJob(
  name: string,
  ctx: JobContext,
  fn: (ctx: JobContext) => Promise<Record<string, unknown>>,
): Promise<JobResult> {
  const startedAt = new Date()
  console.log(`[job:${name}] Starting — triggered by ${ctx.triggeredBy}`)

  try {
    const data = await fn(ctx)
    const finishedAt = new Date()
    const durationMs = finishedAt.getTime() - startedAt.getTime()

    console.log(`[job:${name}] Completed in ${durationMs}ms`, JSON.stringify(data))

    return {
      jobName: name,
      startedAt,
      finishedAt,
      durationMs,
      success: true,
      data,
    }
  } catch (error) {
    const finishedAt = new Date()
    const durationMs = finishedAt.getTime() - startedAt.getTime()
    const message = error instanceof Error ? error.message : 'Unknown error'

    console.error(`[job:${name}] Failed in ${durationMs}ms:`, message)

    return {
      jobName: name,
      startedAt,
      finishedAt,
      durationMs,
      success: false,
      error: message,
    }
  }
}
