import type { SadadConfig } from './config';

export const SADAD_API_BASE = 'https://api-s.sadad.qa/api';
/** Warm-instance login cache. Cap at 15 minutes. */
export const SADAD_TOKEN_TTL_MS = 15 * 60_000;

export type SadadFetch = typeof fetch;

export type SadadApiClientOptions = {
  config: SadadConfig;
  fetchImpl?: SadadFetch;
  timeoutMs?: number;
  retries?: number;
};

export class SadadApiError extends Error {
  constructor(
    message: string,
    readonly kind: 'timeout' | 'http' | 'auth' | 'parse' = 'http',
  ) {
    super(message);
    this.name = 'SadadApiError';
  }
}

type TokenCache = {
  merchantKey: string;
  token: string;
  expiresAt: number;
};

let tokenCache: TokenCache | null = null;

function merchantKey(config: SadadConfig) {
  return `${config.merchantId}\0${config.website}`;
}

/** Test / 401-refresh seam. Production code clears via getSadadAccessToken. */
export function clearSadadTokenCache() {
  tokenCache = null;
}

async function withTimeout(fetchImpl: SadadFetch, url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SadadApiError('SADAD_LOOKUP_TIMEOUT', 'timeout');
    }
    throw new SadadApiError(error instanceof Error ? error.message : 'SADAD_LOOKUP_FAILED', 'http');
  } finally {
    clearTimeout(timer);
  }
}

async function requestJson(
  fetchImpl: SadadFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  retries: number,
): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await withTimeout(fetchImpl, url, init, timeoutMs);
      const text = await response.text();
      let body: unknown = null;
      if (text) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
        }
      }
      if (response.status === 401 || response.status === 403) {
        throw new SadadApiError('SADAD_LOOKUP_AUTH', 'auth');
      }
      if (!response.ok) {
        throw new SadadApiError(`SADAD_LOOKUP_HTTP_${response.status}`, 'http');
      }
      return body;
    } catch (error) {
      last = error;
      const retryable = error instanceof SadadApiError
        && (error.kind === 'timeout' || error.kind === 'http');
      if (!retryable || attempt === retries) throw error;
    }
  }
  throw last instanceof Error ? last : new SadadApiError('SADAD_LOOKUP_FAILED');
}

export async function loginSadadApi(options: SadadApiClientOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const retries = options.retries ?? 1;
  const body = await requestJson(
    fetchImpl,
    `${SADAD_API_BASE}/userbusinesses/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sadadId: options.config.merchantId,
        secretKey: options.config.secretKey,
        domain: options.config.website,
      }),
    },
    timeoutMs,
    retries,
  );
  const token = body && typeof body === 'object' && 'accessToken' in body
    ? String((body as { accessToken?: unknown }).accessToken ?? '')
    : '';
  if (!token) throw new SadadApiError('SADAD_LOOKUP_AUTH', 'auth');
  return token;
}

/** Cached login for the warm instance. Force bypasses a still-valid cache. */
export async function getSadadAccessToken(
  options: SadadApiClientOptions,
  force = false,
): Promise<string> {
  const key = merchantKey(options.config);
  const now = Date.now();
  if (!force && tokenCache && tokenCache.merchantKey === key && tokenCache.expiresAt > now) {
    return tokenCache.token;
  }
  const token = await loginSadadApi(options);
  tokenCache = {
    merchantKey: key,
    token,
    expiresAt: now + SADAD_TOKEN_TTL_MS,
  };
  return token;
}

export type SadadListedTransaction = Record<string, unknown>;

const LIST_KEYS = ['transactions', 'data', 'result', 'items'] as const;

function extractTransactionList(body: unknown): SadadListedTransaction[] {
  if (Array.isArray(body)) return body as SadadListedTransaction[];
  if (!body || typeof body !== 'object') {
    throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
  }
  const record = body as Record<string, unknown>;
  if ('error' in record || 'message' in record) {
    // Explicit error envelope — never treat as an empty list.
    throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
  }
  for (const key of LIST_KEYS) {
    if (!(key in record)) continue;
    const value = record[key];
    if (Array.isArray(value)) return value as SadadListedTransaction[];
    throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
  }
  throw new SadadApiError('SADAD_LOOKUP_PARSE', 'parse');
}

/** List transactions for our website_ref_no (order id). */
export async function listSadadTransactionsByOrderId(
  orderId: string,
  accessToken: string,
  options: SadadApiClientOptions,
): Promise<SadadListedTransaction[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const retries = options.retries ?? 1;
  const query = new URLSearchParams({
    'filter[website_ref_no]': orderId,
    'filter[skip]': '0',
    'filter[limit]': '10',
  });
  const body = await requestJson(
    fetchImpl,
    `${SADAD_API_BASE}/transactions/listTransactions?${query}`,
    {
      method: 'GET',
      headers: {
        Authorization: accessToken,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
    },
    timeoutMs,
    retries,
  );
  return extractTransactionList(body);
}
