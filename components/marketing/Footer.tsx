import Link from 'next/link'

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <Link href="/" className="site-footer-logo">Tetra<span>magnet</span></Link>
          <p>Gmail outreach, scheduled follow-ups and reply tracking for small teams.</p>
        </div>
        <nav aria-label="Product">
          <h2>Product</h2>
          <Link href="/#features">Features</Link>
          <Link href="/#how-it-works">How it works</Link>
          <Link href="/#safety">Sending controls</Link>
          <Link href="/#faq">FAQ</Link>
        </nav>
        <nav aria-label="Company">
          <h2>Company</h2>
          <Link href="/about">About</Link>
          <Link href="/contact">Contact</Link>
        </nav>
        <nav aria-label="Legal">
          <h2>Legal</h2>
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/refund">Refund policy</Link>
        </nav>
      </div>
    </footer>
  )
}
