import Link from 'next/link'

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-[#0a0a0f] text-[#f0f0f8]">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <div className="mb-8">
          <Link href="/" className="text-2xl font-extrabold tracking-tight">
            out<span className="text-[#4f8ef7]">reach</span>
          </Link>
        </div>

        <h1 className="text-3xl font-bold mb-2">Terms of Service</h1>
        <p className="text-sm text-[#7a7a8c] mb-10">Last updated: May 2026</p>

        <div className="space-y-8 text-sm leading-relaxed text-[#c0c0d0]">

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">1. Acceptance of Terms</h2>
            <p>By accessing or using Outreach (“the Service”), you agree to be bound by these Terms of Service. If you do not agree to these terms, you may not use the Service. These terms apply to all users, including free and paid subscribers.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">2. Description of Service</h2>
            <p>Outreach is a SaaS platform for managing email outreach campaigns, leads, follow-ups, and sender accounts. Features include campaign management, email scheduling, template management, and analytics. The Service is provided on an “as-is” basis and features may change over time.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">3. User Accounts</h2>
            <p className="mb-2">You are responsible for maintaining the confidentiality of your account credentials. You agree to:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Provide accurate and complete registration information.</li>
              <li>Notify us immediately of any unauthorized access to your account.</li>
              <li>Be responsible for all activity that occurs under your account.</li>
              <li>Not share your login credentials with unauthorized third parties.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">4. Acceptable Use Policy</h2>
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
            <p className="mt-2">Violation of this policy may result in immediate account suspension without refund.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">5. Payment Terms</h2>
            <p>Paid plans are billed in advance on a monthly or annual basis. All payments are processed securely via Stripe. Prices are subject to change with 30 days’ notice. You are responsible for all applicable taxes. Upgrades take effect immediately; downgrades take effect at the next billing cycle.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">6. Cancellation Policy</h2>
            <p>You may cancel your subscription at any time from your account settings. Upon cancellation, you retain access to the Service until the end of your current billing period. We do not provide refunds for unused time on a current billing period except where required by law.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">7. Limitation of Liability</h2>
            <p>To the maximum extent permitted by law, Outreach shall not be liable for any indirect, incidental, special, consequential, or punitive damages arising from your use of the Service, including but not limited to loss of data, revenue, or business opportunities. Our total liability to you for any claim shall not exceed the amount you paid us in the 12 months preceding the claim.</p>
          </section>

          <section>
            <h2 className="text-base font-bold text-[#f0f0f8] mb-3">8. Governing Law</h2>
            <p>These Terms shall be governed by and construed in accordance with applicable law. Any disputes arising under these Terms shall be subject to the exclusive jurisdiction of the courts in the jurisdiction where the service is operated. If any provision of these Terms is found to be unenforceable, the remaining provisions will remain in full force.</p>
          </section>

        </div>

        <div className="mt-12 pt-6 border-t border-[rgba(255,255,255,0.07)] text-xs text-[#7a7a8c] flex gap-4">
          <Link href="/privacy" className="hover:text-[#4f8ef7]">Privacy Policy</Link>
          <Link href="/login" className="hover:text-[#4f8ef7]">Sign In</Link>
        </div>
      </div>
    </div>
  )
}
