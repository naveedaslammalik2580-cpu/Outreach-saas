/**
 * Routes that render without a signed-in workspace and never read brands.
 *
 * `BrandProvider` renders these at once, even for a signed-in user whose brands
 * are still loading. Anything not listed is treated as a dashboard page and
 * waits for a brand — the safe default, since a dashboard page mounted early
 * would send brand-scoped requests with no brand.
 */
const PUBLIC_PATHS = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/accept-invite',
  '/terms',
  '/privacy',
  '/unsubscribed',
]

export function isPublicPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false
  return PUBLIC_PATHS.some((p) => pathname === p || (p !== '/' && pathname.startsWith(`${p}/`)))
}
