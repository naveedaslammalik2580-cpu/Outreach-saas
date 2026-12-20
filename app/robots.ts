import type { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/marketing/metadata'

/**
 * Only public marketing pages are crawlable. The app itself, auth
 * screens and API routes are disallowed.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/pricing', '/about', '/contact', '/terms', '/privacy', '/refund'],
      disallow: [
        '/api/',
        '/dashboard',
        '/leads',
        '/outreach',
        '/batches',
        '/campaigns',
        '/replies',
        '/resources',
        '/settings',
        '/notifications',
        '/login',
        '/register',
        '/forgot-password',
        '/reset-password',
        '/verify-email',
        '/accept-invite',
        '/unsubscribed',
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  }
}
