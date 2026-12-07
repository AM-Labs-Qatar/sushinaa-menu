import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { AMENDED_PRINT_SQL, ARRIVED_SQL, CASHIER_SHIFTS_SQL, CLOSED_AT_SQL, COUPONS_SQL, EDIT_SQL, ORDER_NUMBER_SQL, ORDER_SCHEMA, ORDER_SURFACE_SQL, ORDER_VOID_SQL, OXIPOS_SQL, PRINT_SQL, STAFF_POS_SQL, STAFF_SCHEMA, SUPERVISOR_PIN_SQL, TENDER_CARD_LAST4_SQL, TENDER_POSITION_SQL } from '../src/ordering/schema';
import { AUDIT_SCHEMA } from '../src/cms/audit';

import { LIVE_DATABASE_HOST } from '../src/lib/deploy-env';

function run(code: string, env: Record<string, string>) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--eval', code], {
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, CMS_DATABASE_AUTH_TOKEN: '', CMS_PUBLIC_MENU_SOURCE_URL: '', CMS_ENV_GUARD: 'report', ...env },
  });
  assert.equal(result.status, 0, result.stderr || String(result.error));
}
test('importing the order route with VERCEL=1 does not throw', () => {
  run("import('./src/app/api/orders/route.ts').then(() => console.log('imported'))", {
    VERCEL: '1', VERCEL_ENV: 'preview', CMS_DATABASE_URL: 'libsql://placeholder.invalid',
    ORDERING_PREVIEW_ENABLED: '',
  });
  run("import('./src/app/api/orders/route.ts').then(() => console.log('imported'))", {
    VERCEL: '1', VERCEL_ENV: 'preview', CMS_DATABASE_URL: '',
  });
});
test('ordering refuses to run or create tables on the live database host', () => {
  // No connection is made: initOrders must reject before constructing the lazy client.
  run(`(async () => {
    const assert = (await import('node:assert/strict')).default;
    globalThis.fetch = () => { throw new Error('network must not be touched'); };
    const repository = (await import('./src/ordering/checkout/repository.ts')).default;
    await assert.rejects(repository.initOrders(), /ORDERING_UNAVAILABLE/);
    const route = (await import('./src/app/api/orders/route.ts')).default;
    const orderUrl = 'http://order.localhost/api/orders';
    for (const response of [
      await route.GET(new Request(orderUrl)),
      await route.POST(new Request(orderUrl, { method: 'POST' })),
    ]) {
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {code:'ORDERING_UNAVAILABLE'});
    }
  })().catch(e => { console.error(e); process.exit(1); })`, {
    VERCEL: '1', VERCEL_ENV: 'preview', NODE_ENV: 'development', ORDERING_PREVIEW_ENABLED: 'true',
    CMS_DATABASE_URL: `libsql://${LIVE_DATABASE_HOST}`,
  });
});
test('order bootstrap and additive migration have identical SQL', () => {
  const statements = (file: string) => readFileSync(file, 'utf8').split(';').map(s => s.trim()).filter(Boolean);
  assert.deepEqual(statements('db/migrations/0002_orders.sql'), ORDER_SCHEMA);
  assert.deepEqual(statements('db/migrations/0003_order_number.sql'), ORDER_NUMBER_SQL);
  assert.deepEqual(statements('db/migrations/0004_staff_access.sql'), STAFF_SCHEMA);
  assert.deepEqual(statements('db/migrations/0005_order_printing.sql'), PRINT_SQL);
  assert.equal(readFileSync('db/migrations/0006_order_edits.sql', 'utf8').trim(), `${EDIT_SQL.join(';\n')};`);
  assert.deepEqual(statements('db/migrations/0008_customer_arrived.sql'), ARRIVED_SQL);
  assert.deepEqual(statements('db/migrations/0009_coupons.sql'), COUPONS_SQL);
  assert.deepEqual(statements('db/migrations/0010_oxipos.sql'), OXIPOS_SQL);
  assert.deepEqual(statements('db/migrations/0011_order_surface.sql'), ORDER_SURFACE_SQL);
  assert.equal(readFileSync('db/migrations/0012_staff_pos.sql', 'utf8').trim(), `${STAFF_POS_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0013_tender_card_last4.sql', 'utf8').trim(), `${TENDER_CARD_LAST4_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0014_order_void.sql', 'utf8').trim(), `${ORDER_VOID_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0015_supervisor_pin.sql', 'utf8').trim(), `${SUPERVISOR_PIN_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0016_amended_print.sql', 'utf8').trim(), `${AMENDED_PRINT_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0017_cashier_shifts.sql', 'utf8').trim(), `${CASHIER_SHIFTS_SQL.join(';\n')};`);
  assert.equal(readFileSync('db/migrations/0019_tender_position.sql', 'utf8').trim(), `${TENDER_POSITION_SQL.join(';\n')};`);
  const auditIndex = AUDIT_SCHEMA.find((s) => s.startsWith('CREATE INDEX IF NOT EXISTS audit_order_status'));
  assert.ok(auditIndex);
  assert.equal(readFileSync('db/migrations/0020_audit_order_status.sql', 'utf8').trim(), `${auditIndex};`);
  assert.deepEqual(statements('db/migrations/0021_order_closed_at.sql').slice(0, 2), CLOSED_AT_SQL);
});

test('mock gateway cannot be enabled in production', () => {
  run(`(async () => {
    const assert = (await import('node:assert/strict')).default;
    const guard = (await import('./src/cms/env-guard.ts')).default;
    assert.throws(() => guard.assertPaymentProviderAllowed(), /Production must not use a mock/);
    const route = (await import('./src/app/api/orders/[id]/mock-pay/route.ts')).default;
    const response = await route.POST(new Request('http://localhost/api/orders/x/mock-pay', {method:'POST'}), {params:Promise.resolve({id:'x'})});
    assert.equal(response.status,404);
  })().catch(e => { console.error(e); process.exit(1); })`, {
    VERCEL: '1', VERCEL_ENV: 'production', APP_ENV: 'prod', PAYMENT_PROVIDER: 'mock', CMS_DATABASE_URL: 'file:/tmp/unused-mock-guard.db',
  });
});
