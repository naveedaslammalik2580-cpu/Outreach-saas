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

/**
 * Account email — password reset, address verification, welcome — is **not**
 * governed by `EMAIL_DELIVERY_ENABLED`.
 *
 * That control exists to stop *outreach*: mail this product sends on a user's
 * behalf to their leads. Account email is different in kind. It is transactional
 * mail to someone who has just asked for it, and withholding it locks that
 * person out of their own account — which is exactly what happened: a password
 * reset silently sent nothing, because `getResend()` in the transactional module
 * asserted the outreach control and threw, and the caller swallowed the error to
 * avoid revealing whether an address exists.
 *
 * It still has a kill switch, but an opt-out one: set
 * `TRANSACTIONAL_EMAIL_ENABLED=false` to suppress account email deliberately.
 * Anything else — including unset — sends at runtime, so a missing variable
 * can never silently lock users out; instead `validateEnv` refuses to start
 * in production until the operator sets the variable explicitly to `true`
 * or `false` (finding 56). The decision is required, the failure mode is not
 * a silent one.
 */
export function isTransactionalEmailEnabled(): boolean {
  return process.env['TRANSACTIONAL_EMAIL_ENABLED'] !== 'false'
}

export const TRANSACTIONAL_EMAIL_DISABLED_MESSAGE =
  'Account email is disabled by TRANSACTIONAL_EMAIL_ENABLED=false'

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
