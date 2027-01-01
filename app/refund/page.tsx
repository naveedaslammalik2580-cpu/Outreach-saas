import Link from 'next/link'
import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'
import { SiteNav } from '@/components/marketing/SiteNav'
import { Footer } from '@/components/marketing/Footer'

export const metadata: Metadata = pageMetadata({
  title: 'Refund and cancellation policy — Tetramagnet',
  description: 'Tetramagnet refund and cancellation policy.',
  path: '/refund',
})

export default function RefundPage() {
  return (
    <>
      <SiteNav />
      <main className="pricing-page">
        <div className="pricing-inner contact-inner">
          <p className="pricing-eyebrow">LEGAL</p>
          <h1 className="pricing-title">Refund and cancellation policy</h1>
          <p className="pricing-sub">Effective date: 20 December 2026</p>
          <div className="about-copy">
            <p>
              Tetramagnet is currently free while in early access. No card is
              required, nothing is charged, and there is therefore nothing to
              refund or cancel during early access.
            </p>
            <p>
              For account or data requests, <Link href="/contact">contact support</Link>.
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
