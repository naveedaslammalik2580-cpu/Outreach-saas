/**
 * How often screens that show delivery state refresh themselves.
 *
 * Opens, replies, bounces and notifications all arrive from outside the browser
 * — a tracking pixel load, a provider webhook — so nothing in the page knows to
 * revalidate. These screens poll instead.
 *
 * Applied only where a change arrives on its own and matters promptly: email
 * lists and history, replies, the activity feed and the
 * notification bell. Settings, brands, templates and sender accounts change
 * only when someone in the page changes them, and are left alone.
 *
 * SWR does not poll a hidden tab (`refreshWhenHidden` is false by default), so
 * a background tab costs nothing until it is looked at again.
 */
export const STATUS_REFRESH_MS = 30_000

/** Spread into a `useSWR` options object: `{ ...STATUS_POLLING }`. */
export const STATUS_POLLING = { refreshInterval: STATUS_REFRESH_MS } as const

// Summary reports are less time-sensitive. Task edits still revalidate immediately.
export const OVERVIEW_POLLING = { refreshInterval: 2 * STATUS_REFRESH_MS } as const
