/**
 * The application's own public base URL.
 *
 * Read from `NEXT_PUBLIC_APP_URL`. Every link we put in an email — the password
 * reset, the verification link, the unsubscribe footer, the open-tracking pixel
 * — is built from it, so an unset variable does not fail loudly: it silently
 * mails people `http://localhost:3000` links that work on nobody's machine but
 * the server's. The fallback is kept for local development and now says so in
 * the log, once per process rather than once per email.
 */
let warned = false

export function appBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')

  if (!warned) {
    warned = true
    console.warn(
      '[config] NEXT_PUBLIC_APP_URL is not set — links in outgoing email will point at ' +
        'http://localhost:3000. Set it to the public URL of this deployment.',
    )
  }
  return 'http://localhost:3000'
}
