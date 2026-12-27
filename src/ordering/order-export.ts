import type { Copy } from "@/i18n/copy";
import { formatQatarDateTime } from "@/lib/datetime";
import { ordersExportPaymentLabel } from "./counter-tender";
import type { WorkingLine } from "./edits";
import { formatOrderNumber } from "./order-number";
import { selectionLabel } from "./price";

const exportCopy = {
  pcs: "pcs",
  spicy: "Spicy",
  regular: "Regular",
  dip: "Dip",
} as Copy;

export const ORDER_EXPORT_HEADERS = [
  "Order",
  "Branch",
  "Status",
  "Created (Qatar)",
  "Total QAR",
  "Payment",
  "Item Count",
  "Items",
] as const;

export type OrderExportRowInput = {
  orderNumber: number | null;
  branchId: string;
  status: string;
  createdAt: string;
  totalMinor: number;
  paidAt: string | null;
  paymentMethod: string;
  lines: readonly WorkingLine[];
};

/** Escapes a CSV cell and neutralizes spreadsheet formula injection prefixes. */
export function csvCell(value: unknown): string {
  let s = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

/** Human-readable option details for one exported order line. */
export function formatExportLineOptions(
  line: Pick<
    WorkingLine,
    "kind" | "freeDips" | "extras" | "selection" | "compliment"
  >,
): string {
  const parts: string[] = [];
  if (line.kind && line.selection) {
    const label = selectionLabel(
      {
        kind: line.kind as Parameters<typeof selectionLabel>[0]["kind"],
        freeDips: line.freeDips as Parameters<
          typeof selectionLabel
        >[0]["freeDips"],
        extras: line.extras as Parameters<typeof selectionLabel>[0]["extras"],
      },
      line.selection,
      "en",
      exportCopy,
    );
    if (label) parts.push(label.replaceAll(" · ", ", "));
  }
  if (line.compliment) parts.push("Comp");
  return parts.join(", ");
}

/** Formats all active (non-voided) order lines with quantities and options for CSV export. */
export function formatOrderLineItems(lines: readonly WorkingLine[]): string {
  return lines
    .filter((line) => !line.voided && line.quantity > 0)
    .map((line) => {
      const opts = formatExportLineOptions(line);
      return opts
        ? `${line.quantity}x ${line.name} (${opts})`
        : `${line.quantity}x ${line.name}`;
    })
    .join("; ");
}

/** Total unit count across active (non-voided) lines in an exported order. */
export function countOrderItems(lines: readonly WorkingLine[]): number {
  return lines.reduce(
    (sum, line) =>
      !line.voided && line.quantity > 0 ? sum + line.quantity : sum,
    0,
  );
}

/** Encodes the CSV header row matching `formatOrderExportRow` column order. */
export function orderExportHeaderRow(): string {
  return ORDER_EXPORT_HEADERS.map(csvCell).join(",");
}

/** Encodes one order row including item count and full item sales details as CSV. */
export function formatOrderExportRow(row: OrderExportRowInput): string {
  return [
    formatOrderNumber(row.orderNumber),
    row.branchId,
    row.status,
    formatQatarDateTime(row.createdAt),
    (row.totalMinor / 100).toFixed(2),
    ordersExportPaymentLabel(row),
    countOrderItems(row.lines),
    formatOrderLineItems(row.lines),
  ]
    .map(csvCell)
    .join(",");
}
