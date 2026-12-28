import Link from 'next/link'

export function FinalCTA() {
  return (
    <section className="tm-end" aria-labelledby="tm-final">
      <h2 id="tm-final">Ready to send your first batch?</h2>
      <p>Create a free workspace. You decide when the first email goes out.</p>
      <Link href="/register" className="tm-action">Get started free <span aria-hidden="true">&rarr;</span></Link>
    </section>
  )
}
