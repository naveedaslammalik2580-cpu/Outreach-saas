/**
 * The one server-side error-reporting path.
 *
 * Sentry is optional (no DSN = disabled, see sentry.server.config.ts), so
 * this always keeps a single concise console line for platform logs and
 * additionally reports to Sentry when configured. It replaces ad-hoc
 * `console.error('[area]', err)` calls in the send/dispatch, cron-job,
 * webhook and Gmail paths, which dumped raw error objects — and raw errors
 * from Prisma or a provider can embed recipient addresses, message bodies
 * or credential material.
 *
 * Nothing sensitive leaves through here:
 *  - the reported error is a fresh Error whose message and stack have been
 *    scrubbed of email addresses, bearer/API tokens, long secret-looking
 *    strings and URL query strings;
 *  - tags carry only the area, workspace id, job name and provider;
 *  - extras carry only a numeric status / duration when supplied.
 * Callers must never pass an email address, token or payload in context —
 * the context type has no field that could hold one.
 */
import * as Sentry from '@sentry/nextjs'

export interface CaptureContext {
  /** Stable area label, e.g. 'dispatch', 'job:retry-emails', 'webhook/inbound'. */
  area: string
  workspaceId?: string | null
  job?: string
  provider?: string
  status?: number
  durationMs?: number
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const BEARER_RE = /\bBearer\s+\S+/gi
const KEY_VALUE_RE =
  /\b(access_token|refresh_token|api[_-]?key|client_secret|password|token|secret|authorization)\b\s*[:=]\s*\S+/gi
const LONG_SECRET_RE = /\b[A-Za-z0-9+/=_-]{32,}\b/g
const URL_QUERY_RE = /(https?:\/\/[^\s?]+)\?[^\s]*/g

/** Strips anything that could identify a person or carry a credential. */
export function scrubForReport(text: string): string {
  return text
    .replace(URL_QUERY_RE, '$1?[redacted]')
    .replace(EMAIL_RE, '[email]')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(KEY_VALUE_RE, '$1=[redacted]')
    .replace(LONG_SECRET_RE, '[redacted]')
    .slice(0, 1000)
}

function sanitizedError(error: unknown): Error {
  const original = error instanceof Error ? error : new Error(String(error))
  const clean = new Error(scrubForReport(original.message))
  clean.name = original.name
  if (original.stack) clean.stack = scrubForReport(original.stack)
  return clean
}

/** Reports an unexpected failure. Safe to call when Sentry is disabled. */
export function captureServerError(error: unknown, context: CaptureContext): void {
  const clean = sanitizedError(error)
  console.error(`[${context.area}] ${clean.name}: ${clean.message}`)
  Sentry.captureException(clean, {
    tags: {
      area: context.area,
      ...(context.workspaceId ? { workspace_id: context.workspaceId } : {}),
      ...(context.job ? { job: context.job } : {}),
      ...(context.provider ? { provider: context.provider } : {}),
    },
    extra: {
      ...(context.status !== undefined ? { status: context.status } : {}),
      ...(context.durationMs !== undefined ? { durationMs: context.durationMs } : {}),
    },
    fingerprint: [context.area, clean.name],
  })
}

/** Reports a failure that is a message, not a thrown error (e.g. a provider 5xx). */
export function captureServerMessage(message: string, context: CaptureContext): void {
  captureServerError(new Error(message), context)
}
