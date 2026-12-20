import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'

/** Register page is a client component, so its metadata lives here. */
export const metadata: Metadata = pageMetadata({
  title: 'Create workspace — Tetramagnet',
  description:
    'Create your Tetramagnet workspace. Free while in early access, no card required.',
  path: '/register',
})

export default function RegisterLayout({ children }: { children: React.ReactNode }) {
  return children
}
