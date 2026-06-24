// M-05: Shared password complexity rules applied on register and reset-password.
// Centralised here so policy changes propagate everywhere automatically.

export type PasswordPolicyResult =
  | { valid: true }
  | { valid: false; message: string }

export function validatePasswordComplexity(password: string): PasswordPolicyResult {
  if (password.length < 8) {
    return { valid: false, message: 'Password must be at least 8 characters' }
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one uppercase letter' }
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: 'Password must contain at least one number' }
  }
  if (password.length > 128) {
    return { valid: false, message: 'Password must not exceed 128 characters' }
  }
  return { valid: true }
}
