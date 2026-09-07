/**
 * Single transport used by every client-side API call.
 *
 * In normal operation this is `fetch` verbatim, so the production request path
 * is unchanged. In development mock mode it swaps in an in-memory responder
 * that never touches the network. This is the only seam between the two — no
 * page or client module contains mock branching of its own.
 *
 * The guard is written out inline rather than calling `isMockMode()` so both
 * `process.env` reads are the build-time-inlined literals, making the condition
 * statically false in a production build.
 *
 * Production builds replace the dynamic mock entry point with an inert stub in
 * next.config.js, so fixtures and handlers are not included in artifacts.
 */

export async function clientFetch(input: string, init?: RequestInit): Promise<Response> {
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.NEXT_PUBLIC_MOCK_MODE === 'true'
  ) {
    const { mockFetch } = await import('@/lib/mock/fetch')
    return mockFetch(input, init)
  }
  return fetch(input, init)
}
