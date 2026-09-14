/**
 * Runtime guards for list-shaped API payloads.
 *
 * Why these exist
 * ---------------
 * `ApiResponse<T>` is a compile-time promise, nothing more. The declared `T` is
 * whatever the client function claims, and TypeScript cannot check it against
 * what the route actually sends — the two are only connected by hand. When they
 * drift, the failure is not a type error at build time but a `TypeError` inside
 * a `useMemo` at runtime, which React turns into a blank
 * "Application error: a client-side exception has occurred" for the whole page.
 *
 * That is exactly what happened with the member-senders endpoint: the route
 * returned `{ items, defaultSenderAccountId }` while the client declared a bare
 * array, so `senders.filter(...)` threw and took down the Send dialog, the lead
 * page and the batch controls with it.
 *
 * `?? []` is not protection against this. It only catches `null` and
 * `undefined`; an object, a string, or an error body all sail straight through
 * and blow up on the next `.map`/`.filter`/`.find`. These helpers check the
 * thing they are about to hand back, so a shape the UI did not expect degrades
 * to an empty list and a visible empty state rather than a crash.
 */

/** A payload that carries its rows under `items`, as the paginated routes do. */
interface ItemsEnvelope {
  items: unknown
}

function hasItems(value: unknown): value is ItemsEnvelope {
  return typeof value === 'object' && value !== null && 'items' in value
}

/**
 * The rows out of a list payload, whatever envelope it arrived in.
 *
 * Accepts `{ items: [...] }` (every paginated route, and the member-senders
 * route) and a bare array, because both shapes are in use across the API and a
 * caller should not crash over which one it met. Anything else — an object with
 * no `items`, an error body, a string, `null` — yields `[]`.
 *
 * Returning `[]` rather than throwing is deliberate: a list the UI cannot read
 * is indistinguishable, from the person's point of view, from an empty one, and
 * an empty state is always safe to render. Callers that need to tell "empty"
 * from "broken" apart should check the response's `error` field, which
 * `apiRequest` sets for any non-2xx.
 */
export function readItems<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[]
  if (hasItems(data) && Array.isArray(data.items)) return data.items as T[]
  return []
}

/**
 * Narrows an unknown value to an array, or `[]`.
 *
 * For payloads that are a list at the top level, where `readItems`' envelope
 * handling would be misleading.
 */
export function asArray<T>(data: unknown): T[] {
  return Array.isArray(data) ? (data as T[]) : []
}

/**
 * True when a response carried a payload the caller could not make sense of.
 *
 * Lets a component distinguish "the server said there are none" from "the
 * server sent something this build does not understand", so the second can be
 * surfaced as an error rather than silently shown as an empty list.
 */
export function isMalformedList(data: unknown): boolean {
  if (data === null || data === undefined) return false
  if (Array.isArray(data)) return false
  if (hasItems(data)) return !Array.isArray(data.items)
  return true
}
