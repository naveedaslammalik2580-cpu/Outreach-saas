import crypto from 'crypto'

/**
 * SHA-256 of a bearer token, for storage and lookup.
 *
 * Reset, verification and refresh tokens are credentials: whoever holds one
 * can act as the account. Storing them plaintext meant a database leak was
 * instant account takeover. Only the hash is stored now (in the same
 * columns); the raw token exists only in the email/cookie that carries it.
 * SHA-256 is enough here because the tokens themselves are high-entropy
 * random/JWT values, not human passwords.
 */
export function hashAuthToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}
