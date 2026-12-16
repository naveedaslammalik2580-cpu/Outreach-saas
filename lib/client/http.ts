/**
 * Single transport used by every client-side API call.
 */

export async function clientFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init)
}
