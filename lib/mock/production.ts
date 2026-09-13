/** Production-only replacement for development mock entry points. */
export async function mockFetch(): Promise<Response> {
  throw new Error('Development mock mode is unavailable in production')
}

export function signInAsRole(): null {
  return null
}
