import type { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/marketing/metadata'

/** Live public pages only — no auth screens, no in-app routes. */
const PUBLIC_PAGES = ['/', '/pricing', '/about', '/contact', '/terms', '/privacy', '/refund']

export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.map((path) => ({
    url: `${SITE_URL}${path === '/' ? '' : path}`,
    changeFrequency: path === '/' ? 'weekly' : 'monthly',
    priority: path === '/' ? 1 : 0.6,
  }))
}
