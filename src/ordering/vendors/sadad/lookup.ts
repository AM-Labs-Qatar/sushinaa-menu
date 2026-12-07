import type { VerifiedPaymentFact } from '@/ordering/payment-gateway/types';
import type { SadadConfig } from './config';
import {
  listSadadTransactionsByOrderId,
  loginSadadApi,
  type SadadApiClientOptions,
  type SadadListedTransaction,
} from './api-client';
import { fromTransactionStatus, majorToMinor } from './map-status';

function pickString(row: SadadListedTransaction, keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

function pickAmountMinor(row: SadadListedTransaction) {
  for (const key of ['txnAmount', 'TXN_AMOUNT', 'txnamount', 'amount', 'totalAmount']) {
    const value = row[key];
    if (value == null) continue;
    const minor = majorToMinor(typeof value === 'number' ? value : String(value));
    if (minor != null) return minor;
  }
  return null;
}

function pickStatus(row: SadadListedTransaction) {
  return pickString(row, [
    'transactionStatus',
    'transaction_status',
    'status',
    'txnStatus',
  ]);
}

function pickReference(row: SadadListedTransaction, orderId: string) {
  return pickString(row, [
    'transactionNumber',
    'transaction_number',
    'transactionno',
    'transactionNo',
    'invoicenumber',
    'invoiceNumber',
  ]) || `sadad-lookup:${orderId}`;
}

/** Prefer a paid row when several exist; otherwise the first. */
function chooseRow(rows: SadadListedTransaction[]) {
  if (!rows.length) return null;
  const paid = rows.find((row) => Number(pickStatus(row)) === 3);
  return paid ?? rows[0];
}

/**
 * Authenticated Sadad status for our order id → VerifiedPaymentFact.
 * Empty list means confirmed not paid (failed). Status 0/1 stays processing.
 */
export async function lookupSadadByOrderId(
  orderId: string,
  config: SadadConfig,
  options: Omit<SadadApiClientOptions, 'config'> = {},
): Promise<VerifiedPaymentFact> {
  const clientOptions: SadadApiClientOptions = { config, ...options };
  const token = await loginSadadApi(clientOptions);
  const rows = await listSadadTransactionsByOrderId(orderId, token, clientOptions);
  const row = chooseRow(rows);
  if (!row) {
    return {
      orderId,
      provider: 'sadad',
      reference: `sadad-lookup:${orderId}`,
      amountMinor: 0,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    };
  }

  const amountMinor = pickAmountMinor(row);
  if (amountMinor == null) {
    return {
      orderId,
      provider: 'sadad',
      reference: pickReference(row, orderId),
      amountMinor: 0,
      outcome: 'failed',
      eventKind: 'lookup',
      ourStatus: 'failed',
    };
  }

  const status = pickStatus(row);
  const mapped = fromTransactionStatus(status);
  const code = Number(status);
  const processing = code === 0 || code === 1;
  return {
    orderId,
    provider: 'sadad',
    reference: pickReference(row, orderId),
    amountMinor,
    outcome: code === 3 ? 'paid' : 'failed',
    eventKind: 'lookup',
    ourStatus: code === 3 ? 'paid' : processing ? 'processing' : mapped.ourStatus,
  };
}
