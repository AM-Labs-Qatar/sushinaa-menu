import { requireStaff, failure, OrderError } from "@/ordering/http";
import { widenedBranchScope } from "@/ordering/supervisor-approval";
import {
  kitchenActivitySignal,
  orderActivityVersion,
  KITCHEN_SSE_HEARTBEAT_MS,
  KITCHEN_SSE_MAX_MS,
  KITCHEN_WATCH_MS,
} from "@/ordering/kitchen-watch";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => resolve(), ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Server-Sent Events wake channel for the kitchen Orders board. */
export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, "orders");
    const scope = await widenedBranchScope(
      staff.role,
      staff.branchScope,
      staff.username,
      request.headers.get("x-supervisor-approval"),
    );
    if (scope.kind === "none") throw new OrderError("FORBIDDEN", 403);

    const encoder = new TextEncoder();
    const started = Date.now();
    // Read the counter before the fingerprint so a write between them is seen next tick.
    let version = await orderActivityVersion(scope);
    let last = await kitchenActivitySignal(scope);
    let lastHeartbeat = started;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const write = (chunk: string) =>
          controller.enqueue(encoder.encode(chunk));
        write(
          `event: ready\ndata: ${JSON.stringify({ at: new Date(started).toISOString() })}\n\n`,
        );
        try {
          while (
            !request.signal.aborted &&
            Date.now() - started < KITCHEN_SSE_MAX_MS
          ) {
            await sleep(KITCHEN_WATCH_MS, request.signal);
            const nextVersion = await orderActivityVersion(scope);
            if (nextVersion !== version) {
              version = nextVersion;
              const next = await kitchenActivitySignal(scope);
              if (next !== last) {
                last = next;
                write(
                  `event: kitchen\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`,
                );
              }
            }
            if (Date.now() - lastHeartbeat >= KITCHEN_SSE_HEARTBEAT_MS) {
              lastHeartbeat = Date.now();
              write(`: heartbeat\n\n`);
            }
          }
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            try {
              write(
                `event: error\ndata: ${JSON.stringify({ code: "TEMPORARILY_UNAVAILABLE" })}\n\n`,
              );
            } catch {
              /* stream already closed */
            }
          }
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
      cancel() {
        /* client disconnected */
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return failure(error);
  }
}
