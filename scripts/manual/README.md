# Manual scripts

These are operator tools. Nothing in the app or in `package.json` runs them;
a person runs them by hand, from the project root, only when needed.

**Run with care.** Some of them send real email or write to the database.
The app safety flags still apply (`EMAIL_DELIVERY_ENABLED`,
`ALLOW_EXTERNAL_DIAGNOSTICS`, `DATABASE_OPERATIONS_ENABLED`) — do not flip a
flag just to get past a guard; understand why it is off first.

| Script | What it does |
|---|---|
| `email-diagnostic.ts` | Sends one test email through each configured provider (Brevo/Resend) and prints the raw API response. Usage: `npx tsx scripts/manual/email-diagnostic.ts <to> <from-email> [from-name]` |
| `test-send.ts` | End-to-end send test through the app's own `sendEmail` (Brevo/Resend path). Edit `TO`/`FROM_EMAIL`/`FROM_NAME` in the file first. |
| `verify-signature-ui.cjs` | UI-only smoke test of the signature screens against a completed `.next-signatures-build` build, with database/email/jobs disabled and fixture API data. Run: `node scripts/manual/verify-signature-ui.cjs` |
| `reprocess-unmatched-inbound.cjs` | Recovery tool: re-runs reply matching for inbound mail kept as unmatched. Dry run by default (writes nothing); `--apply` records matched replies. Run: `node --env-file=.env scripts/manual/reprocess-unmatched-inbound.cjs` |

The two scripts that must stay in `scripts/` (used by `package.json` database
commands) are `require-capability.cjs` and `with-migration-url.cjs`.

Neither script exercises the **Gmail own-mailbox** path — test that in the app
by connecting a sender's Gmail and using its test send. A Gmail-connected
sender never falls back to Brevo/Resend, so a green diagnostic here says
nothing about that sender's mailbox.
