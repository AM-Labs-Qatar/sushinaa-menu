import type { PaymentOutcome, PaymentStatus } from '@/ordering/payment-gateway/types';

/** Map Sadad transaction_status codes to our vocabulary. Only place that knows these codes. */
export function fromTransactionStatus(code: number | string | undefined): {
  outcome: PaymentOutcome;
  ourStatus: PaymentStatus;
} {
  if (code == null || code === '') {
    return { outcome: 'failed', ourStatus: 'processing' };
  }
  const raw = String(code).trim();
  if (!/^\d+$/.test(raw)) {
    // Text statuses like "Paid" are unknown — never treat as failed.
    return { outcome: 'failed', ourStatus: 'processing' };
  }
  const n = Number(raw);
  if (n === 3) return { outcome: 'paid', ourStatus: 'paid' };
  if (n === 0 || n === 1) return { outcome: 'failed', ourStatus: 'processing' };
  // Explicit numeric failure codes (e.g. 2, 4, …).
  return { outcome: 'failed', ourStatus: 'failed' };
}

export function fromRespCode(code: string | number | undefined): {
  outcome: PaymentOutcome;
  ourStatus: PaymentStatus;
} {
  if (String(code) === '1') return { outcome: 'paid', ourStatus: 'paid' };
  return { outcome: 'failed', ourStatus: 'failed' };
}

const MAJOR_AMOUNT = /^\d+(\.\d{1,2})?$/;

/** Strict major→minor. Rejects scientific notation, negatives, blanks, excess decimals. */
export function majorToMinor(amount: string | number | undefined) {
  if (amount == null) return null;
  const text = typeof amount === 'number'
    ? (Number.isFinite(amount) ? String(amount) : '')
    : String(amount).trim();
  if (!MAJOR_AMOUNT.test(text)) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
