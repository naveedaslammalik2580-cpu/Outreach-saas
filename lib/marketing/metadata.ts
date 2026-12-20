import type { Metadata } from 'next'

/**
 * Shared metadata for public marketing pages: title, description,
 * canonical URL, Open Graph and Twitter card, all pointing at the
 * live app domain. One helper so every public page follows the
 * same pattern.
 */
export const SITE_URL = 'https://app.tetramagnet.com'

export function pageMetadata({
  title,
  description,
  path,
}: {
  title: string
  description: string
  path: string
}): Metadata {
  const url = `${SITE_URL}${path}`
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: 'Tetramagnet',
      type: 'website',
    },
    twitter: {
      card: 'summary',
      title,
      description,
    },
  }
}
