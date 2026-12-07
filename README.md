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

Set `DATABASE_URL`, `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` in `.env`.
Public sign-up is disabled in `src/lib/auth.ts` (`emailAndPassword.disableSignUp = true`):
`POST /api/auth/sign-up/email` answers `400 EMAIL_PASSWORD_SIGN_UP_DISABLED` and creates
no session. While the database has no users, `/sign-up` is the first-run wizard: two anonymous
procedures — `onboarding.status`, reporting `{ needsSetup }` (the database is empty, and no record
is exposed), and `onboarding.createFirstAdmin`, which creates the first ADMIN in one transaction.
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

The script copies the database with the SQLite online backup API (it reads through the
WAL, so no checkpoint of the running application is needed), normalizes the copy to a
single-file `journal_mode=DELETE` database, proves it is usable (`quick_check` on the copy
plus a table/row-count comparison against the snapshot taken in the same read transaction)
and publishes it atomically. Two snapshots in the same second get `-002`, `-003` suffixes
instead of overwriting each other, and rotation keeps `BACKUP_KEEP` newest copies while
rejecting non-positive or non-numeric values before deleting anything.

```bash
npm run db:restore backups/corvid-20261207-140320.db --force
```

Restore validates the copy first (a single file without wal/shm, `quick_check` clean,
`_prisma_migrations` present), backs up whatever currently sits at `DATABASE_URL`, and then
replaces it — clearing the target's leftover `-wal`/`-shm` with it, because SQLite would
otherwise merge rows that the copy does not contain back into the restored database.
Without `--force`, and while another process holds the target, nothing is
written.

## Stack

Next.js 16, React 19, TypeScript, Tailwind CSS v4, tRPC, TanStack Query, Prisma,
SQLite, Better Auth, Recharts, dnd-kit, Vitest and Playwright.

## Security

- Server-side role guards; the UI is not a trust boundary.
- Any environment fails closed without `BETTER_AUTH_SECRET` — there is no
  default secret in the code, so a build that would sign session cookies with a
  string from this repository cannot start silently (#186).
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
- Experimental `sri` adds `integrity=sha256` to some chunk tags, not all: measured 6 of 22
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
  markup.
- Dependency audit runs in CI as two slices — the whole tree and `--omit=dev` —
  next to the schema drift check, `prisma migrate status` against the CI
  database, and failure-only Playwright artifacts (#186). `high/critical = 0` in
  both slices; the dev-only ESLint chain keeps one low minimatch advisory
  (GHSA-3924-r96c-gp9w), which the CI threshold deliberately does not fail on.
- Request flow is capped with fixed windows and no new dependency: 30/min per
  address on `/api/webhooks/verso`, 1200/min on `/api/trpc/*`. The tRPC number is
  measured, not guessed — a full authenticated tour of 13 sections issues 14
  requests / 35 procedures in 14.1 s (`.evidence/corvid-w5/measure-trpc.json`).
  The key is the `x-forwarded-for` address, which the client writes itself: this
  is a per-source ceiling, not authentication.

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
