# AGENTS.md

Permanent operating rules for AI agents working in this repository.

## 1. The root application is authoritative

The Next.js application at the repository root (`app/`, `components/`, `lib/`,
`middleware/`, `prisma/`, `scripts/`, `tests/`) is the single source of truth.

- Never reintroduce duplicate or mirrored copies of the application tree.
- If a nested tree, export dump, or vendored copy is found, treat the root as
  correct and the copy as stale.
- Do not add a second `.git` directory, lockfile, or `tsconfig.json` anywhere
  below the root.

## 2. Preserve user changes and never expose secrets

- Do not revert, overwrite, or "clean up" the user's own edits. Ask first.
- `.env` and any real credential file are ignored on purpose. Never print,
  echo, diff, log, commit, or paste their values.
- When comparing env files, compare them byte-wise (`cmp`) or with values
  redacted. Never render secret values into terminal output or commit messages.
- Never weaken or remove the Phase 0 fail-closed safety controls.

## 3. No live-system action without explicit authorization

The following require an explicit, in-conversation instruction from the user
before each use. They are never implied by a general task:

- Connecting to any database, or to Supabase, Brevo, Resend, or any other
  external provider.
- Creating, editing, or applying Prisma migrations; `db push`; `db seed`;
  `prisma studio`.
- Sending email of any kind, real or test.
- Starting, triggering, or scheduling cron and background jobs.
- Running diagnostics that make outbound network calls.
- Installing, upgrading, or removing packages.
- Deploying, or pushing to a remote.

Capability flags in `.env` are fail-closed: missing, empty, or any value other
than the exact lowercase string `true` means disabled. Do not flip a flag to get
past a guard.

## 4. Small scoped changes, verified before commit

- Do one phase, one concern, at a time. Do not begin unrelated bug fixing while
  a structural task is open.
- Before committing, run the local TypeScript compiler
  (`node node_modules/typescript/bin/tsc --noEmit --incremental false`) and
  `git diff --check`.
- Before deleting anything untracked, prove it is duplicated or obsolete, and
  say where it is recoverable from.
- Commit messages state what changed and why. Do not bundle unrelated changes.
