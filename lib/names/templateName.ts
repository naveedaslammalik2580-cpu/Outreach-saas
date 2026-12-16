/**
 * A template's name when none was given: its subject, whitespace-collapsed and
 * capped at 120 characters.
 *
 * Safe for client and server: no imports.
 */
export function templateNameFromSubject(subject: string): string {
  const clean = subject.replace(/\s+/g, ' ').trim()
  return clean.length > 120 ? `${clean.slice(0, 117).trimEnd()}…` : clean
}
