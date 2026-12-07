import { db } from '@/cms/db';
import { auditInsert } from '@/cms/audit';
import { initOrders } from './checkout/repository';
import { afterChange } from './write';
import { cancelOpenAttemptsStatement } from './payment-attempt';
import { releaseCouponStatement } from './coupons/repository';
import { isTransitionEdge } from './status';
import { applyVerifiedFact } from './payments';
import type { HostedPaymentGateway } from './payment-gateway/port';
import { gateway } from './payment-gateway/resolve';
import {
  SADAD_PAYMENT_EXPIRY_MS,
  SADAD_RECONCILE_MIN_AGE_MS,
} from './payment-windows';
import { appendPaymentEvent } from './ledger';
import { paymentLog } from './payment-log';
import { NOT_VOIDED } from './visibility';

export type ReconcileAction =
  | 'settled'
  | 'cancelled'
  | 'skipped'
  | 'error'
  | 'late_or_mismatch';

export type ReconcileOrderResult = {
  orderId: string;
  orderNumber: number | null;
  action: ReconcileAction;
  reason?: string;
};

export type ReconcileSadadOptions = {
  gateway?: HostedPaymentGateway;
  now?: Date;
  batchSize?: number;
  deadlineMs?: number;
};

/**
 * Cancel an unpaid placed Sadad order after Sadad confirmed not paid.
 * Unpaid online rows are not kitchen-visible, so transitionOrder cannot see them;
 * legality still uses the status table (placed → cancelled).
 */
export async function cancelExpiredSadadOrder(orderId: string, now = new Date()) {
  if (!isTransitionEdge('placed', 'cancelled')) return false;
  await initOrders();
  const at = now.toISOString();
  const purge = new Date(now.getTime() + 90 * 86400000).toISOString();
  const result = await db.batch([
    {
      sql: `UPDATE orders SET status='cancelled', updated_at=?, purge_after=?
        WHERE id=? AND payment_method='sadad' AND status='placed' AND paid_at IS NULL AND ${NOT_VOIDED}`,
      args: [at, purge, orderId],
    },
    afterChange(auditInsert(
      { actor: 'sadad-reconciler', ip: null, userAgent: null },
      {
        action: 'order.status',
        entityType: 'order',
        entityId: orderId,
        label: 'sadad_expired',
        diff: { status: { from: 'placed', to: 'cancelled' } },
      },
    )),
    // Coupon release must follow the order/audit writes while changes()=1.
    // Attempt cancel comes after so it does not clear that gate.
    releaseCouponStatement(orderId, at),
    cancelOpenAttemptsStatement(orderId, at),
  ], 'write');
  return result[0].rowsAffected === 1;
}

export async function listSadadReconcileCandidates(now = new Date(), limit = 25) {
  await initOrders();
  const cutoff = new Date(now.getTime() - SADAD_RECONCILE_MIN_AGE_MS).toISOString();
  const rows = (await db.execute({
    sql: `SELECT id, order_number, created_at, total_minor FROM orders
      WHERE payment_method='sadad' AND status='placed' AND paid_at IS NULL
        AND created_at<=? AND ${NOT_VOIDED}
      ORDER BY created_at ASC
      LIMIT ?`,
    args: [cutoff, limit],
  })).rows;
  return rows.map((row) => ({
    id: String(row.id),
    orderNumber: row.order_number == null ? null : Number(row.order_number),
    createdAt: String(row.created_at),
    totalMinor: Number(row.total_minor),
  }));
}

function cancelEligible(ourStatus: string) {
  return ourStatus !== 'processing';
}

export async function reconcileOneSadadOrder(
  order: { id: string; orderNumber: number | null; createdAt: string },
  lookup: HostedPaymentGateway,
  now = new Date(),
): Promise<ReconcileOrderResult> {
  const ageMs = now.getTime() - Date.parse(order.createdAt);
  try {
    const fact = await lookup.lookupByOrderId(order.id);
    if (fact.outcome === 'paid') {
      if (fact.amountMinor === 0) {
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'error', reason: 'LOOKUP_AMOUNT_MISSING' };
      }
      const result = await applyVerifiedFact(fact, now);
      if ('latePaid' in result && result.latePaid) {
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'late_or_mismatch', reason: 'late_paid' };
      }
      if ('reason' in result && result.reason === 'AMOUNT_MISMATCH') {
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'late_or_mismatch', reason: 'AMOUNT_MISMATCH' };
      }
      if ('settled' in result && result.settled) {
        await appendPaymentEvent({
          orderId: order.id,
          provider: 'sadad',
          kind: 'reconcile',
          ourStatus: 'paid',
          providerReference: fact.reference,
          amountMinor: fact.amountMinor,
          eventKey: `reconcile:settled:${fact.reference}`,
        }, now);
        paymentLog('info', {
          event: 'reconcile.settled',
          orderId: order.id,
          orderNumber: order.orderNumber ?? undefined,
          provider: 'sadad',
          amountMinor: fact.amountMinor,
          settled: true,
        });
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'settled' };
      }
      if ('alreadyPaid' in result && result.alreadyPaid) {
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'skipped', reason: 'already_paid' };
      }
      return { orderId: order.id, orderNumber: order.orderNumber, action: 'skipped', reason: 'paid_unsettled' };
    }

    if (ageMs >= SADAD_PAYMENT_EXPIRY_MS && cancelEligible(fact.ourStatus)) {
      const cancelled = await cancelExpiredSadadOrder(order.id, now);
      if (cancelled) {
        await appendPaymentEvent({
          orderId: order.id,
          provider: 'sadad',
          kind: 'reconcile',
          ourStatus: 'cancelled',
          providerReference: fact.reference,
          amountMinor: fact.amountMinor || null,
          eventKey: `reconcile:cancelled:${order.id}:${fact.reference}`,
        }, now);
        paymentLog('info', {
          event: 'reconcile.cancelled',
          orderId: order.id,
          orderNumber: order.orderNumber ?? undefined,
          provider: 'sadad',
          reason: 'sadad_confirmed_not_paid',
        });
        return { orderId: order.id, orderNumber: order.orderNumber, action: 'cancelled' };
      }
      return { orderId: order.id, orderNumber: order.orderNumber, action: 'skipped', reason: 'cancel_race' };
    }

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      action: 'skipped',
      reason: fact.ourStatus === 'processing' ? 'still_processing' : 'awaiting_expiry',
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'LOOKUP_FAILED';
    paymentLog('error', {
      event: 'reconcile.lookup_error',
      orderId: order.id,
      orderNumber: order.orderNumber ?? undefined,
      provider: 'sadad',
      reason,
    });
    await db.execute(auditInsert(
      { actor: 'sadad-reconciler', ip: null, userAgent: null },
      {
        action: 'payment.reconcile_error',
        entityType: 'order',
        entityId: order.id,
        label: reason.slice(0, 80),
        diff: { reason },
      },
    )).catch(() => undefined);
    return { orderId: order.id, orderNumber: order.orderNumber, action: 'error', reason };
  }
}

export async function runSadadReconcile(options: ReconcileSadadOptions = {}) {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? 25;
  const deadlineMs = options.deadlineMs ?? 20_000;
  const started = Date.now();
  const lookup = options.gateway ?? gateway();
  const candidates = await listSadadReconcileCandidates(now, batchSize);
  const results: ReconcileOrderResult[] = [];
  for (const candidate of candidates) {
    if (Date.now() - started >= deadlineMs) break;
    results.push(await reconcileOneSadadOrder(candidate, lookup, now));
  }
  return {
    scanned: candidates.length,
    processed: results.length,
    settled: results.filter((r) => r.action === 'settled').length,
    cancelled: results.filter((r) => r.action === 'cancelled').length,
    errors: results.filter((r) => r.action === 'error').length,
    results,
  };
}
