import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'
import { ContactForm } from '@/components/marketing/ContactForm'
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
      <main className="pricing-page">
        <div className="pricing-inner contact-inner">
          <p className="pricing-eyebrow">CONTACT</p>
          <h1 className="pricing-title">Contact</h1>
          <p className="pricing-sub">
            {supportEmail ? (
              <>Email us at <a href={`mailto:${supportEmail}`}>{supportEmail}</a>, or send a message below.</>
            ) : (
              <>Support email: [SUPPORT EMAIL — TO BE FILLED IN]. You can also send a message below.</>
            )}
          </p>
          <ContactForm />
        </div>
      </main>
      <Footer />
    </>
  )
}
