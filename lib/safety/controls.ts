/**
 * Server-side capability controls for containment and staged recovery.
 *
 * Every capability is disabled unless its environment variable is exactly
 * the lowercase string "true". Do not import this module into client code.
 */

export const EMAIL_DELIVERY_DISABLED_MESSAGE =
  'Email delivery is disabled by the server safety control'

export const BACKGROUND_JOBS_DISABLED_MESSAGE =
  'Background jobs are disabled by the server safety control'

export const DATABASE_OPERATIONS_DISABLED_MESSAGE =
  'Database operations are disabled by the server safety control'

function isExplicitlyEnabled(name: string): boolean {
  return process.env[name] === 'true'
}

export function isEmailDeliveryEnabled(): boolean {
  return isExplicitlyEnabled('EMAIL_DELIVERY_ENABLED')
}

export function isBackgroundJobsEnabled(): boolean {
  return isExplicitlyEnabled('BACKGROUND_JOBS_ENABLED')
}

export function isDatabaseOperationsEnabled(): boolean {
  return isExplicitlyEnabled('DATABASE_OPERATIONS_ENABLED')
}

export function assertEmailDeliveryEnabled(): void {
  if (!isEmailDeliveryEnabled()) throw new Error(EMAIL_DELIVERY_DISABLED_MESSAGE)
}

export function assertBackgroundJobsEnabled(): void {
  if (!isBackgroundJobsEnabled()) throw new Error(BACKGROUND_JOBS_DISABLED_MESSAGE)
}

export function assertDatabaseOperationsEnabled(): void {
  if (!isDatabaseOperationsEnabled()) throw new Error(DATABASE_OPERATIONS_DISABLED_MESSAGE)
}
