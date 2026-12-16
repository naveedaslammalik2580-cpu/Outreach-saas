import { runSequenceWorker } from '@/lib/server/worker'
import { runJob } from './runner'
import type { JobContext, SequenceWorkerLastRun } from './types'

const globalForSequenceWorker = globalThis as unknown as {
  sequenceWorkerLastRun?: SequenceWorkerLastRun
}

/**
 * Sends due sequence steps automatically.
 *
 * Until this job existed, approved sequences only moved when a person
 * pressed "send due": the worker was implemented but nothing scheduled it,
 * and follow-up steps were not even queued once they came due.
 * `runSequenceWorker` queues newly due steps and sends due work; the
 * manual send-due path stays as the on-demand counterpart.
 *
 * Runs through `runJob` like every other job, so it is gated on
 * `BACKGROUND_JOBS_ENABLED` (fail-closed), holds the distributed job lock,
 * and queries as the restricted worker database role. The lock TTL is
 * longer than the default because a pass may send up to 25 messages; the
 * runner renews it while the pass is alive.
 */
export async function sequenceWorkerJob(ctx: JobContext) {
  return runJob(
    'sequence-worker',
    ctx,
    async () => {
      const startedAt = new Date()
      try {
        const result = await runSequenceWorker({
          workerId: `sequence-worker:${process.env.HOSTNAME ?? 'unknown'}:${process.pid}`,
          max: 25,
        })
        globalForSequenceWorker.sequenceWorkerLastRun = {
          startedAt: startedAt.toISOString(),
          finishedAt: new Date().toISOString(),
          enqueued: result.enqueued,
          claimed: result.claimed,
          sent: result.sent,
          failed: result.failed,
          skipped: result.skipped,
          uncertain: result.uncertain,
          stale: result.stale,
        }
        return { ...result }
      } catch (error) {
        globalForSequenceWorker.sequenceWorkerLastRun = {
          startedAt: startedAt.toISOString(),
          finishedAt: new Date().toISOString(),
          enqueued: 0,
          claimed: 0,
          sent: 0,
          failed: 0,
          skipped: 0,
          uncertain: 0,
          stale: 0,
          error: error instanceof Error ? error.message : 'Unknown error',
        }
        throw error
      }
    },
    { lockTtlMs: 10 * 60 * 1000 },
  )
}
