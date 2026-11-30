import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

let db: (typeof import('../src/cms/db'))['db'];
let outbox: typeof import('../src/ordering/outbox');
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sn-outbox-'));
  process.env.CMS_DATABASE_URL = `file:${dir}/orders.db`;
  process.env.CMS_DATABASE_AUTH_TOKEN = '';
  process.env.CMS_ENV_GUARD = 'report';
  process.env.VERCEL = '';
  process.env.VERCEL_ENV = 'preview';
  const repository = await import('../src/ordering/checkout/repository');
  await repository.initOrders();
  ({ db } = await import('../src/cms/db'));
  outbox = await import('../src/ordering/outbox');
});

after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('outbox reader returns undelivered rows once and drains on mark', async () => {
  const orderId = `SU-${randomUUID()}`;
  const now = '2026-10-23T12:00:00.000Z';
  await db.execute({
    sql: `INSERT INTO orders (
      id, session_hash, idempotency_key, request_hash, snapshot, branch_id, order_number,
      total_minor, currency, created_at, updated_at, payment_method, status, order_surface
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [
      orderId, 'sess', randomUUID(), 'hash', '{}', 'down-town', 101100001,
      100, 'QAR', now, now, 'pay_at_pickup', 'placed', 'pickup',
    ],
  });
  const firstId = randomUUID();
  const secondId = randomUUID();
  await db.execute({
    sql: `INSERT INTO order_outbox (id, order_id, event, created_at) VALUES (?,?,?,?)`,
    args: [firstId, orderId, 'order.placed', now],
  });
  await db.execute({
    sql: `INSERT INTO order_outbox (id, order_id, event, created_at) VALUES (?,?,?,?)`,
    args: [secondId, orderId, 'order.paid', '2026-10-23T12:01:00.000Z'],
  });

  const unread = await outbox.readUndeliveredOutbox();
  assert.equal(unread.length, 2);
  assert.equal(unread[0].event, 'order.placed');
  assert.equal(unread[1].event, 'order.paid');

  assert.equal(await outbox.markOutboxDelivered(firstId, new Date('2026-10-23T12:02:00.000Z')), true);
  assert.equal(await outbox.markOutboxDelivered(firstId, new Date('2026-10-23T12:03:00.000Z')), false);

  const remaining = await outbox.readUndeliveredOutbox();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, secondId);
});
