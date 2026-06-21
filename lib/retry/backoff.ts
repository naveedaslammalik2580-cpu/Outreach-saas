import { MAX_RETRY_ATTEMPTS, RETRY_BACKOFF_MINUTES } from './constants'

export function getNextRetryDate(attemptNumber: number): Date {
  const delayMinutes = RETRY_BACKOFF_MINUTES[attemptNumber] ?? RETRY_BACKOFF_MINUTES[MAX_RETRY_ATTEMPTS]!
  const date = new Date()
  date.setMinutes(date.getMinutes() + delayMinutes)
  return date
}

export function shouldRetry(attemptNumber: number): boolean {
  return attemptNumber <= MAX_RETRY_ATTEMPTS
}

export function getRetryDelayLabel(attemptNumber: number): string {
  if (!shouldRetry(attemptNumber)) return 'no more retries'

  const minutes = RETRY_BACKOFF_MINUTES[attemptNumber]
  if (minutes === undefined) return 'no more retries'

  if (minutes < 60) return `${minutes} minutes`
  const hours = minutes / 60
  return hours === 1 ? '1 hour' : `${hours} hours`
}
