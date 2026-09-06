import { acquireJobLock, releaseJobLock } from './lock'
import type { JobResult, JobContext } from './types'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

/**
 * Distributed-safe job runner.
 *
 * Replaces the previous in-memory `inFlight` Set which only prevented
 * concurrent runs on the *same* process. With multiple Azure App Service
 * instances each process had its own Set, causing duplicate campaign sends.
 *
 * The DB-backed lock (JobLock table) ensures exactly one instance runs each
 * named job at a time across the entire fleet. The lock TTL is 2 minutes;
 * if a job crashes without releasing, the next tick can acquire it.
 */
export async function runJob(
  name: string,
  ctx: JobContext,
  fn: (ctx: JobContext) => Promise<Record<string, unknown>>,
): Promise<JobResult> {
  const startedAt = new Date()

  if (!isBackgroundJobsEnabled()) {
    return {
      jobName: name,
      startedAt,
      finishedAt: startedAt,
      durationMs: 0,
      success: false,
      error: BACKGROUND_JOBS_DISABLED_MESSAGE,
    }
  }

  const acquired = await acquireJobLock(name)
  if (!acquired) {
    console.warn(`[job:${name}] Skipping tick — another instance holds the lock`)
    return {
      jobName: name,
      startedAt,
      finishedAt: startedAt,
      durationMs: 0,
      success: true,
      data: { skipped: 'lock-held' },
    }
  }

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
    await releaseJobLock(name)
  }
}
