import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'
import Link from 'next/link'
import { SiteNav } from '@/components/marketing/SiteNav'
import { Footer } from '@/components/marketing/Footer'

export const metadata: Metadata = pageMetadata({
  title: 'About — Tetramagnet',
  description: 'Why I built Tetramagnet: cold email with control, sent from your own Gmail.',
  path: '/about',
})

export default function AboutPage() {
  return (
    <>
      <SiteNav />
      <main className="pricing-page">
        <div className="pricing-inner contact-inner">
          <p className="pricing-eyebrow">ABOUT</p>
          <h1 className="pricing-title">Why I built Tetramagnet</h1>
          <div className="about-copy">
            <p>
              I built Tetramagnet because outreach tools made two mistakes too easy:
              sending a batch you had not really approved, and losing a reply in a
              crowded inbox while follow-ups kept going out. For small teams doing
              low-volume, high-value outreach, one accidental send or one missed
              reply costs more than any automation saves.
            </p>
            <p>
              Tetramagnet sends from your own Gmail, and you approve every batch
              before anything goes out. Replies come back into one workspace, and
              when someone replies, their follow-ups stop automatically.
            </p>
            <p>
              I am an individual developer building this in the open during early
              access. If something is unclear or broken, I would rather hear about
              it directly.
            </p>
            <p>
              <Link href="/contact">Contact me</Link>
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
