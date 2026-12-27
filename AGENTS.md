<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

- Never write, repoint, redeploy, or migrate live Turso (`sushinaa-cms`), and never push or merge to `main`. Pull requests target `dev`.
- Run `npm run lint && npm run typecheck && npm run fmt:check && npm run ci:secrets && npm test` after code changes. Lint, typecheck, and format need Bun 1.5+ on `PATH`. Unit tests stay on `node:test`.
- To launch, drive and prove a change on a scratch DB, follow `.cursor/skills/verify-sushinaa-menu/SKILL.md`. Build with `npx next build`, never `npm run build`.
