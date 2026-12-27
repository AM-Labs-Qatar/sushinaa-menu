import {
  fitTicketScript,
  thermalDocumentCss,
} from "@/components/order/ThermalPaper";

const PRINT_TIMEOUT_MS = 60_000;

/** The ticket route is a full Next.js page. Its client boots inside `about:srcdoc` and throws, and Safari then prints the admin tab. Keep the ticket markup and its fit script only. */
function ticketDocument(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script").forEach((script) => {
    // The flight payload quotes fitTicket, so a contains-check would keep Next's bootstrap.
    if (!script.textContent?.startsWith("function fitTicket()"))
      script.remove();
  });
  const number =
    doc.querySelector(".ticket-number")?.getAttribute("data-order-number") ||
    doc.querySelector(".ticket-number")?.textContent?.trim();
  doc.title = number ? `Order ${number}` : "Ticket";
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function standaloneThermalDocument(sheetHtml: string, title: string): string {
  const links = Array.from(
    document.head.querySelectorAll('link[rel="stylesheet"]'),
  )
    .map((el) => el.outerHTML)
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8" /><title>${escapeHtml(title)}</title>${links}<style>:root{--color-white:#fff;--color-black:#000;}${thermalDocumentCss}</style></head><body>${sheetHtml}<script>${fitTicketScript}</script></body></html>`;
}

/**
 * Auto-print runs while staff type in the admin page. Give the frame focus only for the
 * synchronous print() call, then hand it back, so no keystroke lands in the hidden frame.
 */
function printFocused(win: Window) {
  const previous = document.activeElement;
  try {
    win.focus();
  } catch {
    /* print still targets this frame */
  }
  try {
    win.print();
  } finally {
    window.focus();
    if (
      previous instanceof HTMLElement &&
      previous !== document.body &&
      previous.isConnected
    )
      previous.focus({ preventScroll: true });
  }
}

function printFrameDocument(srcdoc: string, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    // A real size, off-screen. Safari prints the parent tab when this frame is 0×0.
    frame.style.cssText =
      "position:fixed;left:-120mm;top:0;width:80mm;height:100vh;border:0";
    document.body.appendChild(frame);
    frame.onload = async () => {
      const win = frame.contentWindow;
      if (!win) {
        frame.remove();
        reject(new Error("frame"));
        return;
      }
      let finished = false;
      const timer = win.setTimeout(() => {
        if (finished) return;
        finished = true;
        frame.remove();
        reject(new Error("timeout"));
      }, timeoutMs);
      const finish = () => {
        if (finished) return;
        finished = true;
        win.clearTimeout(timer);
        frame.remove();
        resolve();
      };
      win.addEventListener("afterprint", finish, { once: true });
      // Do not race the logo or Arabic font against the print dialog.
      try {
        await Promise.all([
          win.document.fonts.ready,
          ...Array.from(win.document.images).map((img) => img.decode()),
        ]);
        if (!finished) printFocused(win);
      } catch {
        if (!finished) {
          finished = true;
          win.clearTimeout(timer);
          frame.remove();
          reject(new Error("print-assets"));
        }
      }
    };
    frame.srcdoc = srcdoc;
  });
}

export async function printTicket(
  id: string,
  timeoutMs = PRINT_TIMEOUT_MS,
  copy?: "kitchen" | "packing",
): Promise<void> {
  const query = copy ? `?copy=${copy}` : "";
  const response = await fetch(`/cms/orders/${id}/ticket${query}`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("ticket");
  const html = await response.text();
  await printFrameDocument(ticketDocument(html), timeoutMs);
}

/** Print Copy 1 (Kitchen/Chef) then Copy 2 (Packing/Customer Bag) for one kitchen claim. */
export async function printKitchenCopies(
  id: string,
  timeoutMs = PRINT_TIMEOUT_MS,
): Promise<void> {
  await printTicket(id, timeoutMs, "kitchen");
  await printTicket(id, timeoutMs, "packing");
}

export async function printSettlementReceipt(
  id: string,
  extras?: { receivedMinor?: number; changeMinor?: number },
  timeoutMs = PRINT_TIMEOUT_MS,
): Promise<void> {
  const params = new URLSearchParams();
  if (extras?.receivedMinor != null)
    params.set("received", String(extras.receivedMinor));
  if (extras?.changeMinor != null)
    params.set("change", String(extras.changeMinor));
  const query = params.toString() ? `?${params}` : "";
  const response = await fetch(`/cms/orders/${id}/settlement${query}`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("settlement");
  const html = await response.text();
  await printFrameDocument(ticketDocument(html), timeoutMs);
}

/** Print a single 80mm thermal element (e.g., an embedded Cashier-Out Report) in an isolated iframe. */
export async function printThermalHtml(
  sheetHtml: string,
  title: string,
  timeoutMs = PRINT_TIMEOUT_MS,
): Promise<void> {
  await printFrameDocument(
    standaloneThermalDocument(sheetHtml, title),
    timeoutMs,
  );
}
