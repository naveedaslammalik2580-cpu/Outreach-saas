/**
 * Development-only mock mode switch.
 *
 * Mock mode lets the frontend run with no database, no provider credentials and
 * no network access. It is a development aid only — see lib/mock/README.md.
 *
 * Two independent conditions must both hold, so a production bundle can never
 * enable it even if the environment variable is set by mistake:
 *   1. NODE_ENV must not be 'production'
 *   2. NEXT_PUBLIC_MOCK_MODE must be exactly the lowercase string 'true'
 *
 * Both values are read at runtime from values Next inlines at build time, so a
 * production build can only ever evaluate this to `false`.
 *
 * Note: webpack still emits the mock module as a separate lazy chunk even in a
 * production build (the dynamic import in lib/client/http.ts sits in a dead
 * branch, but the chunk is generated anyway). That chunk is never requested,
 * because nothing can make this function return true in production. The demo
 * data it holds is entirely fabricated and contains no secret material.
 */
export function isMockMode(): boolean {
  if (process.env.NODE_ENV === 'production') return false
  return process.env.NEXT_PUBLIC_MOCK_MODE === 'true'
}

/** Artificial latency (ms) so loading spinners and disabled states are visible. */
export const MOCK_LATENCY_MS = 220

/**
 * Substring that forces a simulated 500 from any create/update handler, so the
 * error states of real screens can be exercised on demand.
 */
export const MOCK_SERVER_ERROR_TRIGGER = '!error'

/** Password length the mock login enforces, mirroring the real validation rule. */
export const MOCK_MIN_PASSWORD_LENGTH = 8
