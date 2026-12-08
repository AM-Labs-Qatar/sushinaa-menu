/**
 * Local-only proof harness for add-item PIN gating and kitchen poll latency.
 * Uses a disposable file DB. Never points at live Turso.
 */
import { mkdtempSync, writeFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { menuSchema } from '../src/cms/schema';
import { defaultSelection, unitPrice } from '../src/ordering/price';
import { withOrderingMode } from '../src/branches/ordering-modes';
import { prepareTestDb } from '../tests/helpers/test-db';
import { POLL_OK_MS, POLL_BACKOFF_MS, pollDelay } from '../src/components/admin/order-poller';

const nodeRequire = createRequire(import.meta.url);
const outDir = process.argv[2] || '/opt/cursor/artifacts';
mkdirSync(outDir, { recursive: true });

const ADMIN_TOKEN = 'proof-admin-token';
const STAFF_TOKEN = 'proof-staff-token';

function installStaffCookie(token: string) {
  const headers = nodeRequire('next/headers') as { cookies: unknown };
  headers.cookies = async () => ({
    get: (name: string) => (name === 'sushinaa-admin' ? { value: token } : undefined),
  });
}

function post(url: string, body: unknown) {
  return new Request(url, {
    method: 'POST',
    headers: { origin: 'http://localhost', host: 'localhost', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'sn-proof-'));
  process.env.CMS_DATABASE_URL = `file:${join(dir, 'test.db')}`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  delete process.env.CMS_PUBLIC_MENU_SOURCE_URL;

  await prepareTestDb(process.env.CMS_DATABASE_URL);
  installStaffCookie(ADMIN_TOKEN);

  const repository = await import('../src/ordering/checkout/repository');
  await repository.initOrders();
  const { db } = await import('../src/cms/db');
  const baseMenu = menuSchema.parse(JSON.parse(readFileSync('data/initial-menu.json', 'utf8')));
  const menu = {
    ...baseMenu,
    branches: baseMenu.branches.map((branch) =>
      branch.slug === 'down-town'
        ? { ...branch, orderingModes: withOrderingMode(branch.orderingModes ?? ['pickup'], 'staff', true), hours: branch.hours.map(() => ({ open: 0, close: 1440 })) }
        : { ...branch, hours: branch.hours.map(() => ({ open: 0, close: 1440 })) },
    ),
  };
  const dish = menu.dishes.find(
    (d) => d.channels.pickup.visible && d.channels.pickup.available && d.kind.type === 'simple' && unitPrice(d, defaultSelection(d)) > 0,
  )!;
  const selection = defaultSelection(dish);
  const unit = Math.round(unitPrice(dish, selection) * 100);

  await db.execute({ sql: 'INSERT INTO menu (id, revision, content) VALUES (1, 1, ?)', args: [JSON.stringify(menu)] });
  const now = new Date().toISOString();
  for (const [userId, username, token, role, branchId] of [
    ['US-proof-admin', 'proof-admin', ADMIN_TOKEN, 'admin', null],
    ['US-proof-staff', 'proof-staff', STAFF_TOKEN, 'branch_staff', 'down-town'],
  ] as const) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,?,?,1,NULL,?,?)`,
      args: [userId, username, 'x', role, branchId, now, now],
    });
    await db.execute({
      sql: `INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at) VALUES (?,?,?,?,?)`,
      args: [createHash('sha256').update(token).digest('hex'), userId, 1, Date.now() + 3_600_000, now],
    });
  }

  const createRoute = await import('../src/app/api/admin/orders/route');
  const editsRoute = await import('../src/app/api/admin/orders/[id]/edits/route');
  const approval = await import('../src/ordering/supervisor-approval');
  await approval.setSupervisorPin('down-town', '1234', { actor: 'proof-admin', ip: null, userAgent: null });

  async function place(plate: string) {
    installStaffCookie(ADMIN_TOKEN);
    const response = await createRoute.POST(post('http://localhost/api/admin/orders', {
      branchId: 'down-town',
      plate,
      instructions: '',
      idempotencyKey: randomUUID().replace(/-/g, ''),
      lines: [{ dishId: dish.id, selection, quantity: 1, note: '', expectedUnitMinor: unit }],
    }));
    const body = await response.json() as { id?: string; code?: string };
    if (response.status !== 201) throw new Error(`place failed ${response.status} ${JSON.stringify(body)}`);
    return body.id!;
  }

  function edit(id: string, body: unknown) {
    return editsRoute.POST(post(`http://localhost/api/admin/orders/${id}/edits`, body), { params: Promise.resolve({ id }) });
  }

  const orderId = await place('PROOF1');
  await db.execute({ sql: "UPDATE orders SET status='preparing' WHERE id=?", args: [orderId] });
  installStaffCookie(STAFF_TOKEN);

  const addStarted = Date.now();
  const addRes = await edit(orderId, {
    kind: 'add_item', dishId: dish.id, selection, quantity: 1, reasonCode: 'customer_request',
  });
  const addBody = await addRes.json();
  const addMs = Date.now() - addStarted;

  const reduceRes = await edit(orderId, { kind: 'qty', lineId: 'L0', quantity: 1, reasonCode: 'customer_request' });
  const reduceBody = await reduceRes.json();

  const voidRes = await edit(orderId, { kind: 'void', lineId: 'L0', reasonCode: 'customer_request' });
  const voidBody = await voidRes.json();

  const raiseRes = await edit(orderId, { kind: 'qty', lineId: 'L0', quantity: 2, reasonCode: 'customer_request' });
  const raiseBody = await raiseRes.json();

  const results = {
    pollOkMs: POLL_OK_MS,
    pollBackoffMs: [...POLL_BACKOFF_MS],
    worstCaseKitchenAppearMs: pollDelay(0),
    priorWorstCaseMs: 15_000,
    orderId,
    addWithoutPin: { status: addRes.status, body: addBody, ms: addMs },
    raiseQtyWithoutPin: { status: raiseRes.status, body: raiseBody },
    reduceQtyWithoutPin: { status: reduceRes.status, body: reduceBody },
    voidWithoutPin: { status: voidRes.status, body: voidBody },
  };

  const jsonPath = join(outDir, 'proof-api-results.json');
  writeFileSync(jsonPath, JSON.stringify(results, null, 2));

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>POS add-items + kitchen delay proof</title>
<style>
body{font:16px/1.45 ui-sans-serif,system-ui;margin:32px;background:#111;color:#f5f5f5}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin:28px 0 8px}
.ok{color:#7dffa3}.bad{color:#ff8f8f}.card{border:1px solid #333;border-radius:12px;padding:16px;margin:12px 0;background:#1a1a1a}
code{background:#000;padding:2px 6px;border-radius:6px}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #333;padding:8px;text-align:left}
</style></head><body>
<h1>POS add items + kitchen delay proof</h1>
<p>Local disposable DB only. Measured ${new Date().toISOString()}.</p>
<div class="card"><h2>1. Add item without supervisor PIN</h2>
<p class="${addRes.status === 200 ? 'ok' : 'bad'}">POST edits add_item → HTTP ${addRes.status} in ${addMs}ms</p>
<pre>${JSON.stringify(addBody, null, 2)}</pre></div>
<div class="card"><h2>2. Raise qty without supervisor PIN</h2>
<p class="${raiseRes.status === 200 ? 'ok' : 'bad'}">POST edits qty↑ → HTTP ${raiseRes.status}</p>
<pre>${JSON.stringify(raiseBody, null, 2)}</pre></div>
<div class="card"><h2>3. Reduce qty without PIN (must reject)</h2>
<p class="${reduceRes.status === 403 ? 'ok' : 'bad'}">POST edits qty↓ → HTTP ${reduceRes.status} code=${(reduceBody as {code?: string}).code}</p>
<pre>${JSON.stringify(reduceBody, null, 2)}</pre></div>
<div class="card"><h2>4. Void / remove without PIN (must reject)</h2>
<p class="${voidRes.status === 403 ? 'ok' : 'bad'}">POST edits void → HTTP ${voidRes.status} code=${(voidBody as {code?: string}).code}</p>
<pre>${JSON.stringify(voidBody, null, 2)}</pre></div>
<div class="card"><h2>5. Kitchen delivery latency (poll interval)</h2>
<table>
<tr><th>Metric</th><th>Before</th><th>After</th></tr>
<tr><td>POLL_OK_MS (worst-case wait after a successful poll)</td><td>15000</td><td>${POLL_OK_MS}</td></tr>
<tr><td>Failure backoff</td><td>30s / 60s / 120s</td><td>${POLL_BACKOFF_MS.join(' / ')} ms</td></tr>
<tr><td>pollDelay(0)</td><td>15000</td><td>${pollDelay(0)}</td></tr>
</table>
<p>Root cause: kitchen Orders UI learns about new punches only via <code>createOrderPoller</code>. Previous interval was 15s, so tickets commonly appeared 10–20s late. No SSE/push path exists. Fix: shorten the healthy poll to ${POLL_OK_MS}ms.</p>
</div>
</body></html>`;
  const htmlPath = join(outDir, 'proof-add-items-kitchen-delay.html');
  writeFileSync(htmlPath, html);
  console.log(JSON.stringify({ jsonPath, htmlPath, results }, null, 2));
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
