import type { JobResult, JobContext } from './types'

const inFlight = new Set<string>()

export async function runJob(
  name: string,
  ctx: JobContext,
  fn: (ctx: JobContext) => Promise<Record<string, unknown>>,
): Promise<JobResult> {
  const startedAt = new Date()

  if (inFlight.has(name)) {
    console.warn(`[job:${name}] Skipping tick — previous run still in flight`)
    return { jobName: name, startedAt, finishedAt: startedAt, durationMs: 0, success: true, data: { skipped: 'in-flight' } }
  }

  inFlight.add(name)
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
  } finally {
    inFlight.delete(name)
  }
}
