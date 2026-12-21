import type { Metadata } from 'next'
import Link from 'next/link'
import { pageMetadata } from '@/lib/marketing/metadata'

import { Footer } from '@/components/marketing/Footer'
export const metadata: Metadata = pageMetadata({
  title: 'Privacy Policy — Tetramagnet',
  description: 'How Tetramagnet handles your data, including Gmail sending access.',
  path: '/privacy',
})

export default function PrivacyPage() {
  return (
    <>
    <div className="min-h-screen bg-bg text-ink">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <div className="mb-8">
          <Link href="/" className="text-2xl font-extrabold tracking-tight">
            Tetra<span className="text-accent">magnet</span>
          </Link>
        </div>

        <h1 className="text-3xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-sm text-muted mb-10">Effective date: 20 December 2026 · Last updated: December 2026</p>

        <div className="space-y-8 text-sm leading-relaxed text-ink">

          <section>
            <h2 className="text-base font-bold text-ink mb-3">1. What Data We Collect</h2>
            <p className="mb-2">We collect the following categories of data when you use Tetramagnet:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className="text-ink">Account data:</strong> name, email address, password (stored as a bcrypt hash), workspace name, and role.</li>
              <li><strong className="text-ink">Lead data:</strong> contact information you upload, including names, email addresses, company, phone numbers, and notes.</li>
              <li><strong className="text-ink">Email activity:</strong> sent emails, open events, click events, reply events, and bounce notifications received from your email provider.</li>
              <li><strong className="text-ink">Mailbox connection:</strong> if you connect Gmail, the Google refresh token that lets Tetramagnet send from your mailbox, stored encrypted using AES-256-GCM. We request send-only access and do not read your inbox. There is no SMTP credential flow.</li>
              <li><strong className="text-ink">Usage data:</strong> activity logs, session tokens, and IP addresses for security and rate-limiting purposes.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">2. How We Use It</h2>
            <p className="mb-2">We use the data we collect to:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Provide and operate the Service, including sending emails on your behalf.</li>
              <li>Authenticate your identity and maintain your session.</li>
              <li>Display analytics and metrics about your outreach campaigns.</li>
              <li>Detect and prevent abuse, fraud, and unauthorized access.</li>
              <li>Improve and develop new features of the Service.</li>
              <li>Comply with legal obligations.</li>
            </ul>
            <p className="mt-2">We do not sell your data or your leads’ data to third parties.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">3. Email Sending and Unsubscribe Rights</h2>
            <p className="mb-2">You are responsible for ensuring that you have the legal right to contact everyone in your lead lists. Tetramagnet provides built-in unsubscribe handling:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Any lead who unsubscribes is immediately blocked from receiving future emails through Tetramagnet.</li>
              <li>Unsubscribe suppression is workspace-scoped: the address is blocked across that workspace and pending sequences to it are stopped.</li>
              <li>You must honour unsubscribe requests from your recipients in compliance with CAN-SPAM and GDPR.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">4. Data Retention</h2>
            <p>We retain your data for as long as your workspace is active. There is currently no self-service account deletion or data export in the Service; to request deletion or a copy of your data, contact us at the address below and we will handle the request manually, except where retention is required by law.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">5. Your Rights (GDPR)</h2>
            <p className="mb-2">If you are located in the European Economic Area (EEA), you have the following rights under GDPR:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong className="text-ink">Access:</strong> Request a copy of the personal data we hold about you.</li>
              <li><strong className="text-ink">Rectification:</strong> Ask us to correct inaccurate or incomplete data.</li>
              <li><strong className="text-ink">Erasure:</strong> Request deletion of your personal data (“right to be forgotten”).</li>
              <li><strong className="text-ink">Portability:</strong> Receive your data in a structured, machine-readable format.</li>
              <li><strong className="text-ink">Restriction:</strong> Ask us to limit how we process your data.</li>
              <li><strong className="text-ink">Objection:</strong> Object to processing of your data for certain purposes.</li>
            </ul>
            <p className="mt-2">These rights are handled manually on request — there is no self-service export or deletion feature yet. To exercise any of these rights, contact us at the address below.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">6. Security</h2>
            <p>We take reasonable technical and organizational measures to protect your data, including TLS encryption in transit, AES-256-GCM encryption for Gmail refresh tokens at rest, bcrypt password hashing, and httpOnly cookie-based session management. No system is perfectly secure; we will notify you of any breach that affects your data as required by applicable law.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">7. Cookies</h2>
            <p>We use essential cookies only: an httpOnly access token cookie (15-minute expiry) and a refresh token cookie (7-day expiry) to maintain your session. We do not use tracking or advertising cookies.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">8. Contact Information</h2>
            <p>For privacy-related enquiries, data access requests, or to report a concern, please contact us at: <span className="text-accent">[YOUR EMAIL — TO BE FILLED IN]</span>. We aim to respond within 30 days.</p>
          </section>

        </div>

        <div className="mt-12 pt-6 border-t border-border text-xs text-muted flex gap-4">
          <Link href="/terms" className="hover:text-accent">Terms of Service</Link>
          <Link href="/login" className="hover:text-accent">Sign In</Link>
        </div>
      </div>
    </div>
    <Footer />
    </>
  )
}