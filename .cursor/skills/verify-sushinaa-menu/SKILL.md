---
name: verify-sushinaa-menu
description: >-
  Launch, drive and prove changes to the Sushinaa QR menu
  (AM-Labs-Qatar/sushinaa-menu, Next.js 16 + libSQL CMS) like a real guest or
  admin, headless, on a scratch SQLite file. Use when checking a fix, PR or
  audit finding.
---

# Verify sushinaa-menu

Surfaces: the public guest menu at `/` (primary, phone-first), the ordering flow, the admin CMS at `/admin`, and the legal and contact pages. Runs on a local SQLite file with no external services.

## Launch

Use a clean checkout of the ref you are verifying, not one someone is editing. Refresh it with `git fetch origin <branch> && git checkout --detach origin/<branch>`. Run from the repo root.

```sh
npm ci
export SN_VERIFY="${TMPDIR:-/tmp}/sn-verify"; mkdir -p "$SN_VERIFY"
export CMS_DATABASE_URL="file:$SN_VERIFY/menu.db"       # scratch DB, never data/menu.db or Turso
export CMS_ADMIN_USERNAME=verify-admin
[ -s "$SN_VERIFY/pw" ] || (node -e 'console.log(crypto.randomUUID())' > "$SN_VERIFY/pw"; chmod 600 "$SN_VERIFY/pw")
export CMS_ADMIN_PASSWORD="$(cat "$SN_VERIFY/pw")"     # throwaway; never echo it
npm run cms:seed            # seeds the original menu (no-op if already seeded)
npx next build              # never `npm run build`: its mark-env step writes to a database
setsid npx next start -p 3015 >"$SN_VERIFY/server.log" 2>&1 & echo $! >"$SN_VERIFY/pid"
```

Use port 3015, not 3005 (`npm run dev`) or 3006 (Playwright's own server), so you never drive someone else's instance. It is ready when `curl -sf localhost:3015/api/menu` returns JSON with `"revision"`.

## Doctor (read-only; run first and after anything surprising)

```sh
kill -0 "$(cat "$SN_VERIFY/pid")" && curl -s localhost:3015/api/menu | head -c 120 && git log -1 --oneline
```

The process must be alive, the menu JSON present, and the SHA the one you mean to verify. If port 3015 answers but the pid is not yours, stop and do not drive it.

## Drive

- **Guest smoke:** `node .cursor/skills/verify-sushinaa-menu/scripts/drive.mjs http://localhost:3015 "$SN_VERIFY/evidence/<tag>"`. At 390px it opens the menu at `/` (the local server is the menu host), the branch picker at `/?pick=1`, then the Down Town menu and the Sushinaa burger sheet, adds it to the cart, checks the sticky CTA shows its price, reloads (the cart persists), reopens the selections, switches to Arabic (`html[dir=rtl]`), then checks that /contact, /privacy, /terms, /thank-you and /admin/login return 200. It exits 0 on PASS.
- **Repo e2e against your server:** `CMS_TEST_URL=http://localhost:3015 npx playwright test --reporter=line --output="$SN_VERIFY/pw-out"`, with the `CMS_ADMIN_*` values above exported. It covers admin CRUD, uploads, ordering, payments on the mock gateway, the activity log and sign-in limits. It mutates the scratch DB, so re-seed from an empty DB when you need clean data.
- **Stable handles:** `#dish-<slug> .slide-hit` (open a dish; the feed overlay intercepts plain role clicks), buttons `Open <Dish> details`, `Add to cart · …`, `Search dishes…`, `Switch to Arabic` / `التبديل إلى الإنجليزية`, `Open selections`, `.sticky-cta`, `Close`; combobox `Category`; filter buttons `All/Veg/Spicy/Seafood`. Admin: labels `Username`, `Password`, button `Sign in`, the nav buttons, `Add item`, `Add category`, `Save item`, tabs `Images/Options`.
- Use a plain viewport (`{ width: 390, height: 844 }`), not Playwright's `devices["iPhone …"]`. Touch emulation makes `.slide-hit` clicks time out.

## Evidence

Each step gets a PNG plus an ARIA snapshot in the evidence folder. Prove the real user path: the action, the resulting state, and a second read-only view for mutations (reload, `/api/menu`, or the admin list). For money flows, also show the ledger rows and payment log events from the scratch DB. Do not call internal setters or insert DB rows directly. A PR description is not proof of wiring: drive the path. Static checks: `npm run lint`, `npm run typecheck`, `npm run fmt:check`, `npm run ci:secrets`, `npm run db:check-migrations`, `npm test`. Lint, typecheck, and format need Bun 1.5+.

## Release gate

The release head must be green on attempt 1. Check with `gh run view <id> --attempt 1`. A red attempt or an empty "rerun CI" commit needs a root-caused note before the merge. A green rerun alone is never proof. For specs that touch changed files, run `npx playwright test <spec> --repeat-each=5`. Live POS collect and settlement print are covered only by e2e.

## Cleanup

`kill -- -"$(cat "$SN_VERIFY/pid")"` stops only the process group you started; never kill by name. Delete `$SN_VERIFY` for a fresh DB. Check that `git status` is clean.

## Known

- The app refuses a local-file DB on Vercel. Remote libSQL (`CMS_DATABASE_URL`, `CMS_DATABASE_AUTH_TOKEN`) is not verified this way, on purpose.
- Sadad test and live keys never mix: `src/cms/env-guard.ts` and `tests/sadad-mode-flags.test.ts` enforce it. Verify payments on the mock gateway only.
