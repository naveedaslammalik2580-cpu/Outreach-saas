import type { Metadata } from 'next'
import Link from 'next/link'
import { pageMetadata, SITE_URL } from '@/lib/marketing/metadata'
import { SiteNav } from '@/components/marketing/SiteNav'
import { ProductTour } from '@/components/marketing/HomeInteractive'
import { FAQ } from '@/components/marketing/FAQ'
import { Footer } from '@/components/marketing/Footer'
import { Hero } from '@/components/marketing/Hero'
import { FinalCTA } from '@/components/marketing/FinalCTA'
import './outreach/outreach.css'
import './home.css'

export const metadata: Metadata = pageMetadata({
  title: 'Send Cold Email from Your Own Gmail | Tetramagnet',
  description:
    'Tetramagnet is cold email outreach software for small teams. Import leads, approve follow-up sequences, send from your own Gmail, and track opens, clicks and replies in one place.',
  path: '/',
})

/** Organization + SoftwareApplication structured data. No invented
 * ratings, reviews or user counts. */
const JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      name: 'Tetramagnet',
      url: SITE_URL,
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Tetramagnet',
      url: SITE_URL,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      description:
        'Cold email outreach for small teams: send from your own Gmail, approve every batch, and manage every reply in one simple workspace.',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
        description: 'Free while in early access, no card required.',
      },
    },
  ],
}

const workflow = [
  ['Connect Gmail', 'Choose your sending address and sign in with Google. You decide when to enable sending.'],
  ['Bring in your leads', 'Upload a spreadsheet, check for duplicates and preview the message each person will receive.'],
  ['Approve your sequence', 'Choose a sending window and review the sequence. Once you approve it, follow-ups run on schedule.'],
]

export default function HomePage() {
  return (
    <div className="tm">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD) }} />
      <SiteNav />
      <main>
        <Hero />
        <ProductTour />
        <section className="tm-wrap tm-steps" id="how-it-works" aria-labelledby="tm-how">
          <p className="tm-kicker">How it works</p>
          <h2 id="tm-how">From a list to a conversation</h2>
          <ol>
            {workflow.map(([title, body], i) => <li key={title}>
              <span className="tm-step">0{i + 1}</span>
              <h3>{title}</h3><p>{body}</p>
            </li>)}
          </ol>
        </section>
        <section className="tm-control" id="safety" aria-labelledby="tm-safety">
          <div className="tm-wrap">
            <div>
              <p className="tm-kicker">Sending controls</p>
              <h2 id="tm-safety">You control the pace.</h2>
              <p>Set a daily limit for each Gmail account. Pause a batch whenever you need to change course.</p>
              <Link href="/register" className="tm-action">Create workspace <span aria-hidden="true">&rarr;</span></Link>
            </div>
            <ul>
              {[
                ['Sign in with Google', 'Authorize sending without sharing your Gmail password. Your refresh token is encrypted in storage.'],
                ['Keep daily limits in check', 'Individual emails and sequences share a mailbox limit. Pending batches wait for the next eligible sending window.'],
                ['Respect every opt-out', 'Unsubscribed addresses are suppressed across your workspace. Recorded replies stop the remaining follow-ups.'],
              ].map(([title, text]) => <li key={title}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2 3.5 6v5c0 5 4.5 9 8.5 11 4-2 8.5-6 8.5-11V6z"/><path d="m8 12 3 3 5-6"/></svg>
                <div><h3>{title}</h3><p>{text}</p></div>
              </li>)}
            </ul>
          </div>
        </section>
        <FAQ />
        <FinalCTA />
      </main>
      <Footer />
    </div>
  )
}
