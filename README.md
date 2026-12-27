# Sushinaa Menu CMS

Bilingual QR menu, car-collection pickup ordering, and CMS/POS admin for Sushinaa (QAR).

## Run locally

Requires Node.js 22+, npm, and Bun 1.5+ for lint, typecheck, and format.

```sh
npm ci
cp .env.example .env.local
npm run cms:seed
npm run dev
```

- Public menu: `http://localhost:3005`
- Admin CMS: `http://localhost:3005/admin` (set `CMS_ADMIN_USERNAME` and `CMS_ADMIN_PASSWORD` in `.env.local` to enable sign-in)
- LAN phone preview over HTTP: `SUSHINAA_PREVIEW_HOST=YOUR_LAN_IP npm run dev -- --hostname 0.0.0.0 --webpack`

## Checks

```sh
npm run lint
npm run typecheck
npm run fmt:check
npm run ci:secrets
npm run db:check-migrations
npm test
# Against a disposable database after `npx next build` (never `npm run build` locally: its mark-env step writes to a database):
npm run test:e2e
```

`npm run lint` runs `bun lint` and the design-token check. `npm run typecheck` runs `bun check`. `npm test` stays on Node's test runner.

- `npm run lint` fails on all-caps UI text: `text-transform: uppercase`, the `uppercase` class, and all-caps copy. Write copy in sentence case. Acronyms of up to three letters (QAR, PIN) are fine.
- `npm run ci:secrets` fails on a written-out password, tests included. Tests generate one with `testPassword()` from `tests/helpers/credentials.ts`. Admin sign-in reads `CMS_ADMIN_USERNAME` and `CMS_ADMIN_PASSWORD` from the environment, and Playwright generates the password for each run.

Drop a database column only in a release after the one that stopped the code using it, because deploy runs `db:migrate` before the new build goes live.
