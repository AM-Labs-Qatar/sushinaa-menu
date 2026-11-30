import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { OrderingUnavailable } from "@/ordering/guard";
import { rateAllowed } from "@/ordering/rate-limit";
import { posPullAllowed } from "@/ordering/surface";
import { oxiposAuthorized } from "@/ordering/vendors/oxipos/auth";
import { oxiposApiKey, branchForShopId } from "@/ordering/vendors/oxipos/config";
import {
  acceptOxiposOrder,
  parsePosExportId,
} from "@/ordering/vendors/oxipos/repository";
import { storefrontFromRequest } from "@/storefront/resolve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/**
 * OXiPOS confirms it imported an order (or acknowledged a cancelled-after-export).
 * POST /api/pos/orders/{pos_export_id}/accepted?shop_id=…
 * Same host gate as GET — refuse on the pickup storefront.
 */
export async function POST(request: Request, { params }: Props) {
  try {
    if (!oxiposAuthorized(request)) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    if (!posPullAllowed(storefrontFromRequest(request))) {
      return NextResponse.json({ code: "POS_UNAVAILABLE_ON_PICKUP" }, { status: 503 });
    }
    const credential = createHash("sha256").update(oxiposApiKey()).digest("hex");
    if (!(await rateAllowed("pos", credential))) {
      return NextResponse.json({ code: "RATE_LIMIT" }, { status: 429 });
    }
    const id = parsePosExportId((await params).id);
    if (id == null) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const shopId = new URL(request.url).searchParams.get("shop_id")?.trim() || "";
    const branchId = shopId ? branchForShopId(shopId) : undefined;
    if (!branchId) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const result = await acceptOxiposOrder(id, branchId);
    if (result === "missing") {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return new NextResponse(null, { status: 200 });
  } catch (error) {
    if (error instanceof OrderingUnavailable) {
      return NextResponse.json({ code: "ORDERING_UNAVAILABLE" }, { status: 503 });
    }
    return NextResponse.json({ code: "TEMPORARILY_UNAVAILABLE" }, { status: 503 });
  }
}
