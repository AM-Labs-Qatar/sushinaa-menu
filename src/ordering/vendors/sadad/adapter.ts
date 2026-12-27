import type { HostedPaymentGateway } from "@/ordering/payment-gateway/port";
import type {
  CheckoutIntent,
  CheckoutLaunch,
  VerifiedPaymentFact,
} from "@/ordering/payment-gateway/types";
import { assertDevSadadLaunchAllowed } from "@/cms/env-guard";
import { buildSadadLaunch } from "./begin";
import { loadSadadConfig, type SadadConfig } from "./config";
import { verifySadadCallback } from "./verify-callback";
import { verifySadadWebhook, WEBHOOK_ACK } from "./verify-webhook";

export type SadadGatewayOptions = {
  config?: SadadConfig;
};

export function createSadadGateway(
  options: SadadGatewayOptions | SadadConfig = {},
): HostedPaymentGateway {
  const config =
    "secretKey" in options && "merchantId" in options
      ? (options as SadadConfig)
      : ((options as SadadGatewayOptions).config ?? loadSadadConfig());
  return {
    name: "sadad",
    webhookAck: WEBHOOK_ACK,
    begin(intent: CheckoutIntent): Promise<CheckoutLaunch> {
      assertDevSadadLaunchAllowed(intent.amountMinor);
      return Promise.resolve(buildSadadLaunch(intent, config));
    },
    verifyCallback(raw: unknown): Promise<VerifiedPaymentFact> {
      return Promise.resolve(verifySadadCallback(raw, config));
    },
    verifyWebhook(raw: unknown): Promise<VerifiedPaymentFact> {
      return Promise.resolve(verifySadadWebhook(raw, config));
    },
  };
}
