import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRINTED_RECEIPT_FILES, casingHits } from "../scripts/design-tokens";

function evalNextConfig(envOverrides: Record<string, string>) {
  const script = `
    const mod = await import('./next.config.ts');
    const cfg = mod.default?.default ?? mod.default;
    const hdrs = await cfg.headers();
    console.log(JSON.stringify({
      removeConsole: cfg.compiler?.removeConsole ?? null,
      headers: hdrs,
    }));
  `;
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script],
    {
      encoding: "utf8",
      cwd: process.cwd(),
      env: { ...process.env, ...envOverrides },
    },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout.trim()) as {
    removeConsole: { exclude?: string[] } | boolean | null;
    headers: Array<{
      source: string;
      headers: Array<{ key: string; value: string }>;
    }>;
  };
}

function rootHeaders(cfg: ReturnType<typeof evalNextConfig>) {
  const entry = cfg.headers.find((h) => h.source === "/(.*)");
  assert.ok(entry, "expected /(.*) security headers");
  return Object.fromEntries(entry.headers.map((h) => [h.key, h.value]));
}

test("next.config.ts keeps Sadad form-action CSP, payment logs in prod, and non-prod noindex", () => {
  const preview = evalNextConfig({
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    APP_ENV: "dev",
    SUSHINAA_LOCAL_HTTP_PREVIEW: "",
  });
  assert.deepEqual(preview.removeConsole, { exclude: ["error", "warn"] });
  const previewHdrs = rootHeaders(preview);
  assert.equal(previewHdrs["X-Robots-Tag"], "noindex, nofollow");
  const csp = previewHdrs["Content-Security-Policy"] ?? "";
  assert.match(csp, /form-action[^;]*'self'/);
  assert.match(csp, /form-action[^;]*https:\/\/sadadqa\.com/);
  assert.match(csp, /form-action[^;]*https:\/\/payment\.sadadqa\.com/);
  assert.match(csp, /upgrade-insecure-requests/);
  assert.ok(previewHdrs["Strict-Transport-Security"]);

  const prod = evalNextConfig({
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    APP_ENV: "prod",
    SUSHINAA_LOCAL_HTTP_PREVIEW: "",
  });
  const prodHdrs = rootHeaders(prod);
  assert.equal(prodHdrs["X-Robots-Tag"], undefined);
  assert.ok(prodHdrs["Strict-Transport-Security"]);

  const testDev = evalNextConfig({
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "production",
    APP_ENV: "dev",
    SUSHINAA_LOCAL_HTTP_PREVIEW: "",
  });
  assert.equal(rootHeaders(testDev)["X-Robots-Tag"], "noindex, nofollow");

  const localHttp = evalNextConfig({
    NODE_ENV: "production",
    VERCEL: "",
    VERCEL_ENV: "",
    APP_ENV: "local",
    SUSHINAA_LOCAL_HTTP_PREVIEW: "1",
  });
  const localHdrs = rootHeaders(localHttp);
  assert.equal(localHdrs["Strict-Transport-Security"], undefined);
  assert.doesNotMatch(
    localHdrs["Content-Security-Policy"] ?? "",
    /upgrade-insecure-requests/,
  );

  // Hosted deployments ignore SUSHINAA_LOCAL_HTTP_PREVIEW even if set.
  const hostedWithLocalFlag = evalNextConfig({
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    APP_ENV: "dev",
    SUSHINAA_LOCAL_HTTP_PREVIEW: "1",
  });
  assert.ok(rootHeaders(hostedWithLocalFlag)["Strict-Transport-Security"]);
});

function walkRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRoutes(full));
    else if (entry.name === "route.ts") out.push(full);
  }
  return out.sort();
}

test("all admin API routes enforce authentication and mutations enforce same-origin", () => {
  const routes = walkRoutes(join(process.cwd(), "src/app/api/admin"));
  assert.ok(routes.length > 0);
  for (const route of routes) {
    const rel = route.slice(process.cwd().length + 1);
    const src = readFileSync(route, "utf8");
    if (rel !== "src/app/api/admin/session/route.ts") {
      assert.match(
        src,
        /\b(?:currentStaff|requireStaff|requireAdmin)\b/,
        `${rel} must check staff/admin authentication`,
      );
    }
    if (/export\s+async\s+function\s+(?:POST|PUT|PATCH|DELETE)\b/.test(src)) {
      assert.match(
        src,
        /\b(?:sameOrigin|requireStaff\s*\(\s*request\b|writeAccess)\b/,
        `${rel} mutation must verify same-origin`,
      );
    }
  }
});

test("Sadad callback GET returns 200 HTML with no-store and absolute Location origin", () => {
  const script = `
    import assert from 'node:assert/strict';
    process.env.PAYMENT_PROVIDER = 'sadad';
    process.env.SADAD_SECRET_KEY = 'test-secret-key';
    process.env.SADAD_MERCHANT_ID = 'test-merchant';
    process.env.SADAD_PUBLIC_ORIGIN = 'https://example.test';
    const { GET } = await import('./src/app/api/payments/callback/route.ts');
    const res = await GET(new Request('https://example.test/api/payments/callback'));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const loc = res.headers.get('location') || '';
    assert.ok(loc.startsWith('https://example.test/'), 'Location must be absolute: ' + loc);
    assert.match(loc, /\\?pay=failed$/);
    const body = await res.text();
    assert.match(body, /https:\\/\\/example\\.test\\//);
  `;
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script],
    {
      encoding: "utf8",
      cwd: process.cwd(),
    },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test("casing check flags all-caps UI text and leaves sentence case and short acronyms", () => {
  assert.equal(casingHits(".x { text-transform: uppercase; }").length, 1);
  assert.equal(casingHits("<span>AMOUNT DUE</span>").length, 1);
  assert.equal(casingHits("{text('OPERATIONS','ع')}").length, 1);
  assert.equal(
    casingHits('<b className="uppercase tracking-wide">x</b>').length,
    1,
  );
  assert.deepEqual(
    casingHits("<span>Amount due</span>{text('QAR','ر.ق')}<i>PIN</i>"),
    [],
  );
});

test("casing check exempts only the printed receipt files", () => {
  const caps =
    '<span>AMOUNT DUE</span><p className="ticket-banner">AMENDED</p>.x { text-transform: uppercase; }';
  for (const file of PRINTED_RECEIPT_FILES)
    assert.deepEqual(casingHits(caps, file), [], file);
  assert.equal(
    casingHits(caps, "src/components/order/CartSheet.tsx").length,
    3,
  );
  assert.equal(
    casingHits(caps, "src/components/checkout/OrderingExperience.tsx").length,
    3,
  );
  assert.equal(
    casingHits(caps, "tmp/src/components/order/Receipt.tsx").length,
    3,
  );
});

test("no eslint-disable for react-hooks/exhaustive-deps: use useEffectEvent for values an effect reads but must not re-run on", () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        /eslint-disable[^\n]*react-hooks\/exhaustive-deps/.test(
          readFileSync(full, "utf8"),
        )
      )
        hits.push(full);
    }
  };
  walk("src");
  assert.deepEqual(hits, []);
});
