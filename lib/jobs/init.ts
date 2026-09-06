import {
  BACKGROUND_JOBS_DISABLED_MESSAGE,
  isBackgroundJobsEnabled,
} from '@/lib/safety/controls'

let initialized = false

export async function initializeJobs(): Promise<void> {
  if (initialized) return
  initialized = true

  if (!isBackgroundJobsEnabled()) {
    console.log(`[jobs] ${BACKGROUND_JOBS_DISABLED_MESSAGE}`)
    return
  }

  if (process.env.NODE_ENV === 'test') {
    console.log('[jobs] Skipping scheduler in test environment')
    return
  }

  console.log('[jobs] Initializing background jobs...')
  const { startScheduler } = await import('./scheduler')
  startScheduler()
}
