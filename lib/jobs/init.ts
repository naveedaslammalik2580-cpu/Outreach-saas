import { startScheduler } from './scheduler'

let initialized = false

export function initializeJobs(): void {
  if (initialized) return
  initialized = true

  if (process.env.NODE_ENV === 'test') {
    console.log('[jobs] Skipping scheduler in test environment')
    return
  }

  console.log('[jobs] Initializing background jobs...')
  startScheduler()
}
