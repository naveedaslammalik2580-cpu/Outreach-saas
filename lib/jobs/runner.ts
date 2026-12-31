import { acquireJobLock, releaseJobLock, renewJobLock, DEFAULT_TTL_MS } from './lock'
import type { JobResult, JobContext } from './types'
import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'
import { runAsWorker } from '@/lib/db/context'
import { captureServerError, captureServerMessage } from '@/lib/observability/capture'

/**
 * Distributed-safe job runner.
 *
 * Replaces the previous in-memory `inFlight` Set which only prevented
 * concurrent runs on the *same* process. With multiple Azure App Service
 * instances each process had its own Set, causing duplicate sends.
 *
 * The DB-backed lock (JobLock table) ensures exactly one instance runs each
 * named job at a time across the entire fleet. The lock TTL is 2 minutes by
 * default (a job may ask for longer) and is renewed while the job runs; if a
 * job crashes without releasing, the next tick can acquire it once the TTL
 * has elapsed — see `lock.ts` for the no-DELETE lifecycle and its crash-recovery
 * semantics.
 *
 * This is also the single place the worker database identity is entered. Both the
 * lock statements and the job body run inside `runAsWorker`, so everything they
 * reach — including shared modules in `lib/db/*`, `lib/server/*` and
 * `lib/email/*` — queries as `outreach_worker` rather than `outreach_app`. The
 * context unwinds when the job settles, including on failure, so worker identity
 * cannot leak into later work on the same process. See `lib/db/context.ts`.
 */
export async function runJob(
  name: string,
  ctx: JobContext,
  fn: (ctx: JobContext) => Promise<Record<string, unknown>>,
  options: { lockTtlMs?: number } = {},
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

  // Everything below runs as `outreach_worker`, lock statements included.
  return runAsWorker(`job:${name}`, async (): Promise<JobResult> => {
  const lockTtlMs = options.lockTtlMs ?? DEFAULT_TTL_MS
  let lock
  try {
    lock = await acquireJobLock(name, lockTtlMs)
  } catch (error) {
    captureServerError(error, { area: 'job:lock', job: name })
    const finishedAt = new Date()
    return {
      jobName: name, startedAt, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime(),
      success: false, error: 'Could not acquire the job lock',
    }
  }
  if (!lock) {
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

  // A job that outlives its lock TTL would be started again by another
  // instance while still running. Renew while alive; if renewal fails the
  // lock was lost and the other instance owns the job now.
  let lockLost = false
  const renewTimer = setInterval(() => {
    void renewJobLock(lock, lockTtlMs)
      .then((held) => {
        // #40: renewal existed but its failure was ignored — a job could
        // run on believing it held a lock another instance had taken.
        // Surface it loudly; the job body cannot be safely aborted
        // mid-send, so downstream idempotency remains the guard.
        if (!held && !lockLost) {
          lockLost = true
          captureServerMessage(
            'Lock lost during run — another instance may start this job concurrently',
            { area: 'job', job: name },
          )
        }
      })
      .catch((err) => captureServerError(err, { area: 'job:lock-renewal', job: name }))
  }, Math.max(10_000, Math.floor(lockTtlMs / 3)))
  renewTimer.unref?.()

  let completed = false
  try {
    const data = await fn(ctx)
    completed = !lockLost
    const finishedAt = new Date()
    const durationMs = finishedAt.getTime() - startedAt.getTime()

    console.log(`[job:${name}] Completed in ${durationMs}ms${lockLost ? ' (LOCK WAS LOST MID-RUN)' : ''}`, JSON.stringify(data))

    return {
      jobName: name,
      startedAt,
      finishedAt,
      durationMs,
      success: completed,
      data,
    }
  } catch (error) {
    const finishedAt = new Date()
    const durationMs = finishedAt.getTime() - startedAt.getTime()
    const message = error instanceof Error ? error.message : 'Unknown error'

    captureServerError(error, { area: 'job', job: name, durationMs })

    return {
      jobName: name,
      startedAt,
      finishedAt,
      durationMs,
      success: false,
      error: message,
    }
  } finally {
    clearInterval(renewTimer)
    await releaseJobLock(lock, completed ? 'completed' : 'failed')
  }
  })
}
