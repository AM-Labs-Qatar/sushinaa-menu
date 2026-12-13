/**
 * Break-it coverage for Sadad lookup safety.
 * Fake fetch + local tmp SQLite only — no live Turso, no real secrets.
 */
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { SadadConfig } from '../src/ordering/vendors/sadad/config';
import { SadadApiError, clearSadadTokenCache, listSadadTransactionsByOrderId, loginSadadApi } from '../src/ordering/vendors/sadad/api-client';
import { lookupSadadByOrderId } from '../src/ordering/vendors/sadad/lookup';

const secret = 'lookup-safety-fake-secret';
const sadadConfig: SadadConfig = {
  secretKey: secret,
  merchantId: '7015085',
  publicOrigin: 'https://example.test',
  website: 'example.test',
  callbackUrl: 'https://example.test/api/payments/callback',
  mode: 'test',
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeFetchSequence(handlers: Array<(url: string, init?: RequestInit) => Promise<Response> | Response>) {
  let i = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const handler = handlers[i];
    if (!handler) throw new Error(`unexpected fetch #${i + 1}: ${url}`);
    i += 1;
    return handler(url, init);
  };
  return { fetchImpl, calls: () => i };
}

describe('listSadadTransactionsByOrderId shape validation', () => {
  const options = { config: sadadConfig, retries: 0, timeoutMs: 2_000 };

  test('unknown body, 200 error/message, and non-array throw parse — never return []', async () => {
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { unexpected: true }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { error: 'nope' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { message: 'fail' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { transactions: 'not-an-array' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, null),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('recognised empty list returns []', async () => {
    assert.deepEqual(
      await listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, []),
      }),
      [],
    );
    assert.deepEqual(
      await listSadadTransactionsByOrderId('SU-1', 'tok', {
        ...options,
        fetchImpl: async () => jsonResponse(200, { transactions: [] }),
      }),
      [],
    );
  });
});

describe('lookupSadadByOrderId golden cases with fake fetch', () => {
  beforeEach(() => {
    clearSadadTokenCache();
  });

  function loginThen(listBody: unknown) {
    return fakeFetchSequence([
      async () => jsonResponse(200, { accessToken: 'tok-1' }),
      async () => jsonResponse(200, listBody),
    ]);
  }

  test('empty list is not-found processing, never failed', async () => {
    const { fetchImpl } = loginThen([]);
    const fact = await lookupSadadByOrderId('SU-empty', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
    assert.equal(fact.outcome, 'failed');
  });

  test('foreign website_ref_no row is ignored → processing', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-OTHER',
      transactionStatus: 3,
      txnAmount: '10.00',
      currency: 'QAR',
      transactionNumber: 'SD-foreign',
    }]);
    const fact = await lookupSadadByOrderId('SU-wanted', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.outcome, 'paid');
  });

  test('USD currency on matching row → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-usd',
      transactionStatus: 2,
      txnAmount: '10.00',
      currency: 'USD',
      transactionNumber: 'SD-usd',
    }]);
    const fact = await lookupSadadByOrderId('SU-usd', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('text status Paid → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-text',
      transactionStatus: 'Paid',
      txnAmount: '10.00',
      currency: 'QAR',
      transactionNumber: 'SD-text',
    }]);
    const fact = await lookupSadadByOrderId('SU-text', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('amount 1e3 on matching row → processing, never failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-sci',
      transactionStatus: 2,
      txnAmount: '1e3',
      currency: 'QAR',
      transactionNumber: 'SD-sci',
    }]);
    const fact = await lookupSadadByOrderId('SU-sci', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'processing');
    assert.notEqual(fact.ourStatus, 'failed');
  });

  test('unknown envelope throws parse and does not invent failed', async () => {
    const { fetchImpl } = loginThen({ weird: true });
    await assert.rejects(
      () => lookupSadadByOrderId('SU-env', sadadConfig, { fetchImpl, retries: 0 }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('200 {error} throws parse', async () => {
    const { fetchImpl } = loginThen({ error: 'gateway down' });
    await assert.rejects(
      () => lookupSadadByOrderId('SU-err', sadadConfig, { fetchImpl, retries: 0 }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'parse',
    );
  });

  test('500 and timeout surface as SadadApiError kinds', async () => {
    clearSadadTokenCache();
    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        config: sadadConfig,
        retries: 0,
        timeoutMs: 2_000,
        fetchImpl: async () => jsonResponse(500, { message: 'no' }),
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'http',
    );

    await assert.rejects(
      () => listSadadTransactionsByOrderId('SU-1', 'tok', {
        config: sadadConfig,
        retries: 0,
        timeoutMs: 20,
        fetchImpl: async (_url, init) => {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => resolve(), 200);
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            });
          });
          return jsonResponse(200, []);
        },
      }),
      (error: unknown) => error instanceof SadadApiError && error.kind === 'timeout',
    );
  });

  test('token cache reuses login across lookups; refreshes once on 401', async () => {
    let logins = 0;
    let lists = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/login')) {
        logins += 1;
        return jsonResponse(200, { accessToken: `tok-${logins}` });
      }
      lists += 1;
      const auth = String((init?.headers as Record<string, string>)?.Authorization
        ?? (init?.headers as Headers | undefined)?.get?.('Authorization')
        ?? '');
      if (lists === 1) {
        assert.equal(auth, 'tok-1');
        return jsonResponse(401, { message: 'expired' });
      }
      assert.equal(auth, 'tok-2');
      return jsonResponse(200, [{
        website_ref_no: 'SU-cache',
        transactionStatus: 3,
        txnAmount: '5.00',
        currency: 'QAR',
        transactionNumber: 'SD-cache',
      }]);
    };
    const first = await lookupSadadByOrderId('SU-cache', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(first.outcome, 'paid');
    assert.equal(logins, 2);
    const before = logins;
    const second = await lookupSadadByOrderId('SU-cache', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(second.outcome, 'paid');
    assert.equal(logins, before);
  });

  test('matching paid QAR row settles as paid', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-paid',
      transactionStatus: 3,
      txnAmount: '7.50',
      currency: 'QAR',
      transactionNumber: 'SD-paid',
    }]);
    const fact = await lookupSadadByOrderId('SU-paid', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.outcome, 'paid');
    assert.equal(fact.ourStatus, 'paid');
    assert.equal(fact.amountMinor, 750);
  });

  test('matching row with explicit failure code maps to failed', async () => {
    const { fetchImpl } = loginThen([{
      website_ref_no: 'SU-fail',
      transactionStatus: 2,
      txnAmount: '7.50',
      currency: 'QAR',
      transactionNumber: 'SD-fail',
    }]);
    const fact = await lookupSadadByOrderId('SU-fail', sadadConfig, { fetchImpl, retries: 0 });
    assert.equal(fact.ourStatus, 'failed');
    assert.equal(fact.outcome, 'failed');
  });
});

describe('loginSadadApi export still works for tests', () => {
  test('login returns access token from body', async () => {
    clearSadadTokenCache();
    const token = await loginSadadApi({
      config: sadadConfig,
      retries: 0,
      fetchImpl: async () => jsonResponse(200, { accessToken: 'abc' }),
    });
    assert.equal(token, 'abc');
  });
});
