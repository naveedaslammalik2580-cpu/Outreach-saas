# Mock mode (development only)

Runs the whole frontend with no PostgreSQL, no Supabase, no Brevo/Resend, no
migrations and no real credentials. Intended for UI work while the database is
unavailable.

## Enabling

Add to `.env.local` (never to a deployed environment):

```
NEXT_PUBLIC_MOCK_MODE=true
```

`.env.example` ships it as `false`. A yellow **DEVELOPMENT MOCK MODE** banner
appears bottom-left whenever it is active.

## Production protection

`isMockMode()` in `config.ts` requires **both**:

1. `process.env.NODE_ENV !== 'production'`
2. `process.env.NEXT_PUBLIC_MOCK_MODE === 'true'`

Both are inlined by Next at build time, so a production build can only evaluate
this to `false` — even if `NEXT_PUBLIC_MOCK_MODE=true` is set while building.
Verified: a production build with the flag forced on still serves the real API.

One caveat, measured rather than assumed: webpack **does** still emit `lib/mock`
as a separate lazy chunk in a production build. The dynamic `import()` in
`lib/client/http.ts` sits in a statically dead branch, but the chunk is
generated regardless. It is never requested at runtime, since nothing can make
the guard true in production, and the data it holds is fabricated demo content
with no secret material — so it is inert, not a leak. Dropping it from the
output entirely would require a webpack alias in `next.config.js`; that was left
alone deliberately as a build-config change beyond this phase.

## How it plugs in

```
lib/client/http.ts  clientFetch()  ──▶ fetch()            (normal)
                                   └─▶ lib/mock/fetch.ts  (mock mode)
```

`clientFetch` is the single seam. `lib/client/api.ts` and `lib/client/auth.ts`
call it instead of `fetch`, so every client module, page and component works
unchanged. No page contains mock branching.

`lib/mock/fetch.ts` returns a real `Response`, so callers parse it exactly as
they parse a server reply. `handler.ts` reproduces the real routes' JSON shapes:
the `{ success, data }` envelope for most routes, and bare objects for
`/api/auth/*`.

## Files

| File | Role |
| --- | --- |
| `config.ts` | The switch, latency, and error-trigger constants |
| `data.ts` | Deterministic demo dataset (all fabricated) |
| `store.ts` | In-memory state and the demo session |
| `handler.ts` | Route table returning real-shaped responses |
| `fetch.ts` | Adapts a route result to a `Response` |

## Signing in

Any password of 8+ characters with a seeded address:

- `ada.admin@example.com` → ADMIN
- `uma.user@example.com` → USER

No password is stored, hashed or compared, and no JWT or refresh token is ever
created. The session is just "which demo user id is active", held in memory.

The banner can also switch role directly via `devSwitchRole()`.

## Exercising edge states

- **Validation errors** — submit a form with required fields blank, or a
  malformed email.
- **Conflicts (409)** — reuse an existing lead/sender/member email.
- **Permission errors (403)** — switch to the USER role, then try to invite or
  remove a member, change the plan, or open reply content on a lead.
- **Server errors (500)** — include `!error` in any text field of a create or
  update form.
- **Unsubscribed (422)** — send to a lead flagged as unsubscribed.
- **Empty states** — search for something that matches nothing.
- **Loading states** — every response is delayed by `MOCK_LATENCY_MS`.

## Limits

State lives in module memory: it survives client-side navigation but resets on
a full page reload. Nothing is written to `localStorage`, `sessionStorage`,
cookies or IndexedDB, so no credential can be persisted.
