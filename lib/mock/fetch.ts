/**
 * Turns a mock route result into a real `Response`, so callers that already
 * parse `fetch` results need no special-casing beyond choosing the transport.
 */
import { MOCK_LATENCY_MS } from './config'
import { routeMockRequest } from './handler'
import { handleLeadImportUpload } from './handlers/leadImport'

function parseBody(init?: RequestInit): unknown {
  // A workbook upload arrives as FormData and is handed to the router intact,
  // so mock mode can validate the real bytes exactly as the server does.
  if (typeof FormData !== 'undefined' && init?.body instanceof FormData) return init.body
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
  const body = parseBody(init)
  const path = new URL(input, 'http://mock.local').pathname

  // Workbook parsing is the only asynchronous route; everything else stays
  // synchronous so the router remains simple to reason about and to test.
  const uploaded = await handleLeadImportUpload(method, path, body)
  const { status, payload } = uploaded ?? routeMockRequest(method, input, body)

  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
