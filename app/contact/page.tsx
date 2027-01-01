import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'
import { ContactForm } from '@/components/marketing/ContactForm'
import { SiteNav } from '@/components/marketing/SiteNav'
import { Footer } from '@/components/marketing/Footer'

export const metadata: Metadata = pageMetadata({
  title: 'Contact — Tetramagnet',
  description: 'Contact Tetramagnet support.',
  path: '/contact',
})

export default function ContactPage() {
  const supportEmail = process.env.SUPPORT_EMAIL?.trim()
  return (
    <>
      <SiteNav />
      <main className="pricing-page">
        <div className="pricing-inner contact-inner">
          <p className="pricing-eyebrow">CONTACT</p>
          <h1 className="pricing-title">Contact</h1>
          <p className="pricing-sub">
            {supportEmail ? (
              <>Email us at <a href={`mailto:${supportEmail}`}>{supportEmail}</a>, or send a message below.</>
            ) : (
              <>Support is temporarily unavailable. Please check back later.</>
            )}
          </p>
          {supportEmail && <ContactForm />}
        </div>
      </main>
      <Footer />
    </>
  )
}
