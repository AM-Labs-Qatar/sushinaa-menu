import type { CheckoutIntent, CheckoutLaunch, VerifiedPaymentFact } from './types';

/** Hosted payment as a service. Implementations live under vendors/. */
export interface HostedPaymentGateway {
  readonly name: string;
  readonly webhookAck: Record<string, unknown>;
  begin(intent: CheckoutIntent): Promise<CheckoutLaunch>;
  verifyCallback(raw: unknown): Promise<VerifiedPaymentFact>;
  verifyWebhook(raw: unknown): Promise<VerifiedPaymentFact>;
  /**
   * Server-to-server status for our order id. Throws on transport/auth errors
   * so callers never cancel blind. Returns a VerifiedPaymentFact for paid,
   * failed, or still-processing outcomes.
   */
  lookupByOrderId(orderId: string): Promise<VerifiedPaymentFact>;
}
