export const MAX_RETRY_ATTEMPTS = 3

export const RETRY_BACKOFF_MINUTES: Record<number, number> = {
  1: 5,
  2: 30,
  3: 120,
}
