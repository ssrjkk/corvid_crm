# Corvid CRM

> **Languages:** [English](README.md) · [Русский](README.ru.md)

CRM for freelance work: deals, invoices, clients, tasks, projects, activities and
analytics in one application. The full Russian documentation is in
[README.ru.md](README.ru.md).

**Site:** https://ssrjkk.github.io/corvid_crm/  
**Source:** https://github.com/ssrjkk/corvid_crm

## Screenshot

![Corvid CRM](docs/screenshots/home.jpg)

## Features

- Sales dashboard with monthly revenue, today's tasks and overdue items.
- Kanban pipeline with drag-and-drop and won/lost deal states.
- Deal cards with tasks, activities, tags, filters and CSV export.
- Invoices with line items, automatic numbering, statuses and PDF printing.
- Clients and companies with CSV import/export.
- Task list and Kanban board, calendar and project deadlines.
- Business templates, custom pipeline stages and custom fields.
- Signed lead intake from a Verso form: `POST /api/webhooks/verso` verifies the
  HMAC signature, creates the lead idempotently and notifies Telegram. Leads are
  read on `/leads`, where ADMIN/MANAGER change their status. An activity record
  is written only when delivery fails (`SKIPPED`/`FAILED`); a sent alert leaves
  no row.
- Command palette with global search.
- Light and dark themes.
- ADMIN, MANAGER and VIEWER roles.
- Password change with current-password proof revokes every other session; an ADMIN can
  reset an employee's password, which revokes all of that employee's sessions. "Sign out
  everywhere" keeps the current session. Password-change attempts are capped at 5 per
  5 minutes per user id, and a new password must not be a common one or contain the
  owner's email local-part or name words.

## Quick start

```bash
git clone https://github.com/ssrjkk/corvid_crm.git
cd corvid_crm
npm install
cp .env.example .env
npx prisma migrate dev
npm run dev
npm run db:seed-demo
```

Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and (in production) `SETUP_TOKEN` in `.env`.
Public sign-up is disabled in `src/lib/auth.ts` (`emailAndPassword.disableSignUp = true`):
`POST /api/auth/sign-up/email` answers `400 EMAIL_PASSWORD_SIGN_UP_DISABLED` and creates
no session. While the database has no users, `/sign-up` is the first-run wizard: two anonymous
procedures — `onboarding.status`, reporting `{ needsSetup, setupTokenRequired }` (the database is empty, and no record
is exposed), and `onboarding.createFirstAdmin`, which creates the first ADMIN in one transaction.
In production the wizard additionally requires `SETUP_TOKEN` (at least 24 characters, compared
through a SHA-256 hash with `timingSafeEqual`); without it the wizard is closed.
After that the wizard is closed for good; ADMIN creates employees in Settings with an explicit role
(VIEWER by default). Corvid is single-tenant by data — rows are not filtered by owner, so an account opened by any visitor
would read every deal, invoice and contact. Demo accounts are seeded straight through Prisma
by `npm run db:seed-demo` (idempotent).
Demo credentials are documented in the Russian README; change them before any shared deployment.

## Checks

```bash
npm test
npm run lint
npx tsc --noEmit
npm audit
npm run build
npm run e2e
npx playwright test --project=a11y
```

CI also runs `npm run db:check` so the Prisma schema cannot drift from migrations.

## Data and backups

SQLite runs in WAL mode. Do not copy only `dev.db` while the application is running.

```bash
npm run db:backup
```

Backups are always encrypted: `BACKUP_KEY` (at least 32 characters, the owner's key kept
outside the repository) is required by the CLI, otherwise no backup is written.
AES-256-GCM with a per-file salt and IV means a copy that leaves the machine cannot be
read without the key, and modified bytes fail authentication. `db:restore` decrypts with
the same `BACKUP_KEY`.

The script copies the database with the SQLite online backup API (it reads through the
WAL, so no checkpoint of the running application is needed), normalizes the copy to a
single-file `journal_mode=DELETE` database, proves it is usable (`quick_check` on the copy
plus a table/row-count comparison against the snapshot taken in the same read transaction),
encrypts it as a stream, and publishes it atomically using a hard link that cannot
overwrite an existing name (the backup filesystem must support hard links). Same-second
suffixes `-002`, `-003` increase monotonically and participate in retention ordering. CLI
backup/rotation runs are serialized; `BACKUP_KEEP` must be a safe positive integer before
any deletion.

```bash
npm run db:restore backups/corvid-20261207-140320.db.enc --force
```

Stop every process using the database before restoring. The copy is decrypted to a
temporary directory with the same `BACKUP_KEY` (a wrong key fails before the target is
touched); it must use DELETE journal
mode, pass integrity/foreign-key checks, and contain Corvid's initial migration and tables.
The application holds a shared SQLite lease in `<DATABASE_PATH>.access.db`; restore holds
an exclusive lease throughout replacement and verification. Never remove that lease file
while a process is running. Older application versions and external SQLite tools do not
participate in this protocol and must be stopped separately.

Restore validates staging and saves the current target before atomic replacement without
pre-deleting the main file. Leftover sidecars are removed, then the installed file's schema
counts and SHA-256 are verified. Failed final verification triggers rollback; a failed
rollback reports the saved safety-copy path. Existing targets require explicit `--force`.

## Stack

Next.js 16, React 19, TypeScript, Tailwind CSS v4, tRPC, TanStack Query, Prisma,
SQLite, Better Auth, Recharts, dnd-kit, Vitest and Playwright.

## Security

- Server-side role guards; the UI is not a trust boundary.
- Audit and deletion: hard deletion stays the policy (no soft delete), but every
  delete mutation and every access operation (employee create/enable/disable,
  role change, password reset/change, session revoke) writes to the append-only
  `AuditLog` inside the same transaction as the mutation: a rollback leaves no
  trace and a successful mutation cannot lose its entry. Snapshots hold only
  meaningful fields, never passwords, hashes or tokens; `actorId` is nulled when
  the account is deleted and the entry survives. Only ADMIN can read the log
  (`audit.list`, `/settings/audit`); there is no procedure to edit or delete entries.
- Data boundary: the app is single-tenant by data — every account sees the same
  CRM records and roles are the only boundary; `Deal.ownerId` is not an access
  boundary. Multi-tenancy is outside the current contract.
- Every environment requires `BETTER_AUTH_SECRET` with at least 32 characters
  and no whitespace; invalid secrets fail at module initialization. Generate a
  random secret (`npx auth secret`), not a memorable or repository-supplied value.
- Production requires an explicit, valid absolute `BETTER_AUTH_URL`, without
  credentials, query or fragment. HTTPS is required except for HTTP loopback
  (`localhost`, `127.0.0.0/8`, `[::1]`) used by local `next start`. Only development
  and tests default to `http://localhost:3000`. Trusted origins are fixed to the
  configured URL's origin, never reflected from `Host` or `x-forwarded-proto`.
- Security headers are pinned by an E2E test that compares the live
  `Content-Security-Policy` for equality with `CSP_HEADER` in `next.config.ts`, not for a
  substring. The policy is `default-src 'self'; script-src 'self' 'unsafe-inline';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
  connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self';
  form-action 'self'`. `script-src 'self' 'unsafe-inline'` is a
  deliberate fallback, not an oversight: a nonce-based policy needs dynamic rendering of
  every route, which is incompatible with Cache Components/PPR (the build is static), and
  Next.js hydration emits inline scripts — measured 2026-12-02: 16 on `/dashboard`, 19 on
  `/`, and the same E2E test compares both counts with the build under test. `unsafe-eval`
  is absent from the production header and asserted separately.
- Experimental `sri` adds `integrity=sha256` to some chunk tags, not all: measured 6 of 23
  `<script src>` tags on `/dashboard`, 6 of 15 on `/`, and 0 of 1 stylesheet — the E2E run
  compares these same pairs against a live measurement of the build under test, so a changed
  build turns the test red instead of leaving the docs stale. Every chunk is
  served from the same origin that `script-src 'self'` already allows, so SRI here hardens the
  supply chain rather than bounding script execution — the execution boundary is the policy.
- CSV formula injection is neutralized and imports are size-limited.
- The Verso intake endpoint requires an HMAC-SHA256 signature over the exact
  body, rejects stale and far-future timestamps, caps the payload, is
  idempotent on `sourceEventId` and fails closed when the secret is unset.
  Submission text is stored and rendered as data, never as HTML or Telegram
  markup. Values beyond CRM field limits are shortened (message: 2,000 characters;
  metadata field values: 1,000 characters). Affected lead cards display a truncation notice.
- Dependency audit runs in CI as two slices — the whole tree and `--omit=dev` —
  next to the schema drift check, `prisma migrate status` against the CI
  database, and failure-only Playwright artifacts (#186). `npm audit` reports
  zero vulnerabilities in both slices; transitive minimatch, parse5, vite and
  mysql2 are pinned through `overrides` to fixed versions.
- Request flow uses process-local fixed 60-second windows: the webhook allows
  30 requests per client key and 200 globally, before HMAC verification; tRPC
  allows 1200 procedure calls per key and 6000 globally, before `getSession`.
  A tRPC batch costs `max(1, info.calls.length)` from the v11 adapter, not one
  unit for the entire batch. Normal UI batching remains enabled; rejected
  attempts also spend the global budget. Exhaustion uses the Russian tRPC
  `TOO_MANY_REQUESTS` response (HTTP 429). Both global windows are stored outside
  the bounded per-key map and cannot be evicted by client-key churn. These are
  per-process protections, reset on restart, not a shared multi-replica limit.
- IP headers are ignored by default: clients share the `unknown` key. Optional
  `TRUSTED_PROXY_IP_HEADER` accepts only `x-real-ip` or `x-forwarded-for`; other
  nonempty values are rejected. Enable it only behind a trusted proxy with no
  direct client access to the app. The proxy must overwrite `x-real-ip` or
  append the real peer address on the right of `x-forwarded-for`. Only the
  selected header is read (rightmost nonempty IP for XFF); absent or invalid IPs
  use `unknown`, with no fallback to another header. This is not authentication.

## Deployment

The app can run on Vercel or a self-hosted Node server. Use PostgreSQL when several
devices need concurrent access. Apply migrations before starting the new build and
take a backup before migrating.

## Documentation

- [Russian README](README.ru.md)
- [Design system](.agents/skills/corvid-design/SKILL.md)
- [Security policy](SECURITY.md)

## License

MIT — see [LICENSE](LICENSE).
