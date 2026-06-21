export const MAX_RETRY_ATTEMPTS = 3

export const RETRY_BACKOFF_MINUTES: Record<number, number> = {
  1: 5,
  2: 30,
  3: 120,
}

export const RETRYABLE_STATUSES = ['FAILED'] as const
export type RetryableStatus = (typeof RETRYABLE_STATUSES)[number]

export const SUPPORTED_WEBHOOK_PROVIDERS = [
  'sendgrid',
  'resend',
  'mailgun',
  'postmark',
  'smtp',
  'generic',
] as const
export type SupportedProvider = (typeof SUPPORTED_WEBHOOK_PROVIDERS)[number]
