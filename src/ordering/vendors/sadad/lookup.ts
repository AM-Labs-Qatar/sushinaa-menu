import type { VerifiedPaymentFact } from '@/ordering/payment-gateway/types';
import type { SadadConfig } from './config';
import {
  SadadApiError,
  clearSadadTokenCache,
  getSadadAccessToken,
  listSadadTransactionsByOrderId,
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

function rowWebsiteRef(row: SadadListedTransaction) {
  return pickString(row, [
    'website_ref_no',
    'websiteRefNo',
    'website_ref',
    'ORDER_ID',
    'orderId',
    'order_id',
  ]);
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

function pickCurrency(row: SadadListedTransaction) {
  return pickString(row, ['currency', 'CURRENCY', 'currencyCode', 'txnCurrency']);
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

function matchingRows(rows: SadadListedTransaction[], orderId: string) {
  return rows.filter((row) => rowWebsiteRef(row) === orderId);
}

/** Prefer a paid matching row when several exist; otherwise the first matching. */
function chooseRow(rows: SadadListedTransaction[]) {
  if (!rows.length) return null;
  const paid = rows.find((row) => fromTransactionStatus(pickStatus(row)).ourStatus === 'paid');
  return paid ?? rows[0];
}

function notFoundFact(orderId: string): VerifiedPaymentFact {
  return {
    orderId,
    provider: 'sadad',
    reference: `sadad-lookup:${orderId}`,
    amountMinor: 0,
    outcome: 'failed',
    eventKind: 'lookup',
    ourStatus: 'processing',
  };
}

function processingFact(orderId: string, reference: string, amountMinor = 0): VerifiedPaymentFact {
  return {
    orderId,
    provider: 'sadad',
    reference,
    amountMinor,
    outcome: 'failed',
    eventKind: 'lookup',
    ourStatus: 'processing',
  };
}

async function listWithAuthRetry(
  orderId: string,
  options: SadadApiClientOptions,
): Promise<SadadListedTransaction[]> {
  let token = await getSadadAccessToken(options);
  try {
    return await listSadadTransactionsByOrderId(orderId, token, options);
  } catch (error) {
    if (!(error instanceof SadadApiError) || error.kind !== 'auth') throw error;
    clearSadadTokenCache();
    token = await getSadadAccessToken(options, true);
    return listSadadTransactionsByOrderId(orderId, token, options);
  }
}

/**
 * Authenticated Sadad status for our order id → VerifiedPaymentFact.
 * Empty / non-matching lists are not-found (processing) — never immediate failed/cancel.
 * failed is reserved for an explicit Sadad failure code on a matching QAR row.
 */
export async function lookupSadadByOrderId(
  orderId: string,
  config: SadadConfig,
  options: Omit<SadadApiClientOptions, 'config'> = {},
): Promise<VerifiedPaymentFact> {
  const clientOptions: SadadApiClientOptions = { config, ...options };
  const rows = matchingRows(await listWithAuthRetry(orderId, clientOptions), orderId);
  const row = chooseRow(rows);
  if (!row) return notFoundFact(orderId);

  const reference = pickReference(row, orderId);
  const currency = pickCurrency(row);
  if (currency && currency.toUpperCase() !== 'QAR') {
    return processingFact(orderId, reference);
  }

  const amountMinor = pickAmountMinor(row);
  if (amountMinor == null) {
    return processingFact(orderId, reference);
  }

  const mapped = fromTransactionStatus(pickStatus(row));
  return {
    orderId,
    provider: 'sadad',
    reference,
    amountMinor,
    outcome: mapped.ourStatus === 'paid' ? 'paid' : 'failed',
    eventKind: 'lookup',
    ourStatus: mapped.ourStatus,
  };
}
