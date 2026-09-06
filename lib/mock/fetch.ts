/**
 * Turns a mock route result into a real `Response`, so callers that already
 * parse `fetch` results need no special-casing beyond choosing the transport.
 */
import { MOCK_LATENCY_MS } from './config'
import { routeMockRequest } from './handler'

function parseBody(init?: RequestInit): unknown {
  if (typeof init?.body !== 'string') return undefined
  try {
    return JSON.parse(init.body) as unknown
  } catch {
    return undefined
  }
}

export async function mockFetch(input: string, init?: RequestInit): Promise<Response> {
  // Small delay so loading spinners and disabled buttons are actually visible.
  await new Promise((resolve) => setTimeout(resolve, MOCK_LATENCY_MS))

  const method = init?.method ?? 'GET'
  const { status, payload } = routeMockRequest(method, input, parseBody(init))

  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
