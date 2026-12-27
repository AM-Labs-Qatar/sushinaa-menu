export type PaymentModeAttention = "mode_mismatch" | "live_money_in_dev";
export type PaymentModeEvent =
  "payment.mode_mismatch" | "payment.live_money_in_dev";

export class PaymentModeMismatchError extends Error {
  constructor(
    readonly details: {
      orderId: string;
      provider: string;
      reference: string;
      amountMinor: number;
      eventKind: "callback" | "webhook";
      attention: PaymentModeAttention;
      event: PaymentModeEvent;
      reason: string;
    },
  ) {
    super(details.event);
    this.name = "PaymentModeMismatchError";
  }
}
