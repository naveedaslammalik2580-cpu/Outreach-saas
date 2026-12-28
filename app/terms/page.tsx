import type { Metadata } from 'next'
import Link from 'next/link'
import { pageMetadata } from '@/lib/marketing/metadata'

import { Footer } from '@/components/marketing/Footer'
export const metadata: Metadata = pageMetadata({
  title: 'Terms of Service — Tetramagnet',
  description: 'Tetramagnet terms of service.',
  path: '/terms',
})

export default function TermsPage() {
  return (
    <>
    <div className="min-h-screen bg-bg text-ink">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <div className="mb-8">
          <Link href="/" className="text-2xl font-extrabold tracking-tight">
            Tetra<span className="text-accent">magnet</span>
          </Link>
        </div>

        <h1 className="text-3xl font-bold mb-2">Terms of Service</h1>
        <p className="text-sm text-muted mb-10">Effective date: 20 December 2026 · Last updated: December 2026</p>

        <div className="space-y-8 text-sm leading-relaxed text-ink">

          <section>
            <h2 className="text-base font-bold text-ink mb-3">1. Acceptance of Terms</h2>
            <p>By accessing or using Tetramagnet (“the Service”), you agree to be bound by these Terms of Service. If you do not agree to these terms, you may not use the Service. These terms apply to all users of the Service.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">2. Description of Service</h2>
            <p>Tetramagnet is a SaaS platform for managing email outreach batches, leads, follow-ups, and sender accounts. Features include batch management, email scheduling, template management, and analytics. The Service is provided on an “as-is” basis and features may change over time.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">3. User Accounts</h2>
            <p className="mb-2">You are responsible for maintaining the confidentiality of your account credentials. You agree to:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Provide accurate and complete registration information.</li>
              <li>Notify us immediately of any unauthorized access to your account.</li>
              <li>Be responsible for all activity that occurs under your account.</li>
              <li>Not share your login credentials with unauthorized third parties.</li>
              <li>Workspace admins may invite members by email; invite links expire after 7 days and can be used once.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">4. Acceptable Use Policy</h2>
            <p className="mb-2">You agree to use the Service only for lawful purposes. You must not:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Send unsolicited bulk email (spam) or messages to recipients who have not given permission.</li>
              <li>Harvest or collect email addresses or personal data without explicit consent.</li>
              <li>Use the Service to distribute malware, phishing content, or fraudulent messages.</li>
              <li>Violate the CAN-SPAM Act, GDPR, CASL, or any other applicable email marketing law.</li>
              <li>Send emails to purchased, rented, or scraped mailing lists.</li>
              <li>Impersonate another person, organization, or entity.</li>
              <li>Attempt to gain unauthorized access to the Service or other users’ data.</li>
            </ul>
            <p className="mt-2">Violation of this policy may result in immediate account suspension.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">5. Plans and Payment</h2>
            <p>The Service does not currently charge for use and has no paid subscription, billing, or in-app cancellation. Any plan label shown in the Service is informational only and does not create a payment obligation. If paid plans are introduced, these Terms will be updated before any charge is made.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">6. Ending Use</h2>
            <p>You may stop using the Service at any time. Workspace admins can remove members, subject to the history safeguards in the Service. There is no self-service workspace deletion yet; <Link href="/contact" className="text-accent underline">contact us</Link> to request removal of workspace data.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">7. Limitation of Liability</h2>
            <p>To the maximum extent permitted by law, Tetramagnet shall not be liable for any indirect, incidental, special, consequential, or punitive damages arising from your use of the Service, including but not limited to loss of data, revenue, or business opportunities.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-ink mb-3">8. Governing Law</h2>
            <p>These Terms shall be governed by and construed in accordance with applicable law. Any disputes arising under these Terms shall be subject to the exclusive jurisdiction of the courts in the jurisdiction where the service is operated. If any provision of these Terms is found to be unenforceable, the remaining provisions will remain in full force.</p>
          </section>

        </div>

        <div className="mt-12 pt-6 border-t border-border text-xs text-muted flex gap-4">
          <Link href="/privacy" className="hover:text-accent">Privacy Policy</Link>
          <Link href="/login" className="hover:text-accent">Sign In</Link>
        </div>
      </div>
    </div>
    <Footer />
    </>
  )
}
