import bcrypt from 'bcryptjs'

const SALT_ROUNDS = 12

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS)
}

export async function comparePassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash)
}

/**
 * A real cost-12 bcrypt hash of a random throwaway value, generated once and
 * hard-coded. It belongs to no account and its plaintext is not recorded
 * anywhere; the comparison result is always discarded by the caller.
 */
const DUMMY_PASSWORD_HASH = '$2a$12$8kcppo1UuJY/oKrkVKYs5uL6JLr0gveEYKQJpP9e5pOm3hiMmeOLK'

/**
 * Runs a full bcrypt comparison against the dummy hash.
 *
 * Login calls this when the submitted email has no account, so the
 * unknown-email path costs the same bcrypt work as the wrong-password path.
 * Without it, response timing alone revealed which addresses are registered
 * even though the status and body were identical.
 */
export async function comparePasswordAgainstDummy(plain: string): Promise<void> {
  await bcrypt.compare(plain, DUMMY_PASSWORD_HASH)
}
