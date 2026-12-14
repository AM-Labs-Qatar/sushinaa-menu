# Sushinaa Menu CMS

Bilingual QR menu, car-collection pickup ordering, and CMS/POS admin for Sushinaa (QAR).

## Run locally

Requires Node.js 22+ and npm.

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
npx tsc --noEmit
npm run ci:secrets
npm run db:check-migrations
npm test
# Against a disposable database after `npm run build`:
npm run test:e2e
```

Drop a database column only in a release after the one that stopped the code using it, because deploy runs `db:migrate` before the new build goes live.
