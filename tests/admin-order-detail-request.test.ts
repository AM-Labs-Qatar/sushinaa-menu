import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminOrderDetailRequest, fetchAdminOrderDetail } from '../src/components/admin/admin-order-detail';

test('order detail fetches send the supervisor approval header when a token is present', async () => {
  assert.deepEqual(adminOrderDetailRequest(), { cache: 'no-store' });
  assert.deepEqual(adminOrderDetailRequest('tok-1'), {
    cache: 'no-store',
    headers: { 'x-supervisor-approval': 'tok-1' },
  });

  const calls: { url: string; init?: RequestInit }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    await fetchAdminOrderDetail('SU-1', 'tok-refresh');
    await fetchAdminOrderDetail('SU-1');
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls[0]?.url, '/api/admin/orders/SU-1');
  assert.deepEqual(calls[0]?.init, {
    cache: 'no-store',
    headers: { 'x-supervisor-approval': 'tok-refresh' },
  });
  assert.deepEqual(calls[1]?.init, { cache: 'no-store' });
});
