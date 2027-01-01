import type { Metadata } from 'next'
import Link from 'next/link'
import { pageMetadata } from '@/lib/marketing/metadata'
import { PricingCards } from '@/components/marketing/PricingCards'
import { SiteNav } from '@/components/marketing/SiteNav'
import { Footer } from '@/components/marketing/Footer'

export const metadata: Metadata = pageMetadata({
  title: 'Pricing — Tetramagnet',
  description:
    'Tetramagnet is free while in early access, no card required. Send cold email from your own Gmail, approve every batch, and manage every reply in one simple workspace.',
  path: '/pricing',
})

const LIMITS: Array<[string, string]> = [
  ['Price', 'Free while in early access'],
  ['Card required', 'No'],
  ['Sending', 'From your own Gmail'],
  ['Batch approval', 'You approve every batch'],
  ['Follow-ups', 'Stop automatically when someone replies'],
  ['Unsubscribe', 'Handled automatically'],
  ['Daily limits', 'Per-sender limits protect your Gmail'],
]

const FAQ: Array<[string, string]> = [
  [
    'Is it really free?',
    'Yes. Tetramagnet is free while in early access, and no card is required to create a workspace.',
  ],
  [
    'What happens when early access ends?',
    'Paid plans will be announced before anything changes. Nothing will be charged without you choosing a plan.',
  ],
  [
    'Do I need my own Gmail?',
    'Yes. Tetramagnet sends from your own Gmail, so your outreach comes from the mailbox your leads already trust.',
  ],
  [
    'Can I stop sending at any time?',
    'Yes. You approve every batch before it sends, and follow-ups stop automatically when someone replies or unsubscribes.',
  ],
]

export default function PricingPage() {
  return (
    <>
      <SiteNav />
    <main className="pricing-page">
      <div className="pricing-inner">
        <p className="pricing-eyebrow">PRICING</p>
        <h1 className="pricing-title">One plan. Free while in early access.</h1>
        <p className="pricing-sub">
          Cold email for small teams who want control: send from your own
          Gmail, approve every batch, and never lose a reply.
        </p>

        <PricingCards />

        <h2 className="pricing-h2">What is included</h2>
        <div className="pricing-table-wrap">
        <table className="pricing-table">
          <tbody>
            {LIMITS.map(([label, value]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        <h2 className="pricing-h2">Questions</h2>
        <div className="pricing-faq">
          {FAQ.map(([q, a]) => (
            <div key={q} className="pricing-faq-item">
              <h3>{q}</h3>
              <p>{a}</p>
            </div>
          ))}
        </div>

        <Link href="/register" className="hero-btn hero-btn-primary pricing-cta">
          Create workspace
        </Link>
      </div>
    </main>
    <Footer />
    </>
  )
}
