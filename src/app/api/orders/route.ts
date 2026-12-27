import { readMenu } from "@/cms/repository";
import { auditContext } from "@/cms/audit";
import { checkoutSchema } from "@/ordering/checkout/validation";
import { quoteOrder } from "@/ordering/checkout/quote";
import {
  checkoutRequestHash,
  existingOrder,
  persistPendingOrder,
  customerOrder,
} from "@/ordering/checkout/repository";
import { menuHasOrderingMode } from "@/branches/ordering-modes";
import {
  reply,
  failure,
  provider,
  writeAccess,
  jsonBody,
  OrderError,
} from "@/ordering/http";
import { orderSession } from "@/ordering/session";
import { rateAllowed } from "@/ordering/rate-limit";
import { storefrontFromRequest } from "@/storefront/resolve";
import { ORDER_SURFACE_PICKUP } from "@/ordering/surface";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const paymentProvider = provider();
    if (storefrontFromRequest(request).mode !== "pickup")
      throw new OrderError("ORDERING_UNAVAILABLE", 503);
    await orderSession(true);
    return reply({ paymentProvider });
  } catch (error) {
    return failure(error);
  }
}
export async function POST(request: Request) {
  try {
    const paymentProvider = provider();
    const storefront = storefrontFromRequest(request);
    if (storefront.mode !== "pickup")
      throw new OrderError("ORDERING_UNAVAILABLE", 503);
    writeAccess(request);
    const key = request.headers.get("idempotency-key");
    if (!key || !/^[a-zA-Z0-9-]{16,80}$/.test(key))
      throw new OrderError("INVALID", 400);
    const parsed = checkoutSchema.parse(await jsonBody(request));
    const session = await orderSession();
    if (!session) throw new OrderError("SESSION_REQUIRED", 401);
    if (!(await rateAllowed("checkout", auditContext(request, null).ip)))
      throw new OrderError("RATE_LIMIT", 429);
    const method =
      parsed.paymentMethod ||
      (paymentProvider === "mock"
        ? "mock"
        : paymentProvider === "sadad"
          ? "sadad"
          : "pay_at_pickup");
    if (method === "mock" && paymentProvider !== "mock")
      throw new OrderError("INVALID_PAYMENT", 400);
    if (method === "sadad" && paymentProvider !== "sadad")
      throw new OrderError("INVALID_PAYMENT", 400);
    if (method === "pay_at_pickup" && paymentProvider === "sadad")
      throw new OrderError("INVALID_PAYMENT", 400);
    const requestHash = checkoutRequestHash(parsed, method);
    const previous = await existingOrder(session, key, requestHash);
    if (previous)
      return reply({
        ...(await customerOrder(previous.id, session)),
        reused: true,
      });
    const { menu, revision } = await readMenu();
    if (!menuHasOrderingMode(menu.branches, parsed.branchId, "pickup"))
      throw new OrderError("BRANCH_UNAVAILABLE", 409);
    const snapshot = await quoteOrder(parsed, menu, new Date());
    // Guest checkout only runs on order.* (checked above), so it is always a pickup ticket.
    const order = await persistPendingOrder(
      session,
      key,
      requestHash,
      snapshot,
      revision,
      method,
      ORDER_SURFACE_PICKUP,
    );
    return reply(
      { ...(await customerOrder(order.id, session)), reused: order.reused },
      order.reused ? 200 : 201,
    );
  } catch (error) {
    return failure(error);
  }
}
