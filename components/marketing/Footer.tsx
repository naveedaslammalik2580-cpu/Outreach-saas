import Link from 'next/link'

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div>
          <Link href="/" className="site-footer-logo">tetra<span>magnet</span></Link>
          <p>Cold email for small teams who want control: send from your own Gmail, approve every batch, and never lose a reply.</p>
        </div>
        <nav aria-label="Product">
          <h2>Product</h2>
          <Link href="/pricing">Pricing</Link>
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
