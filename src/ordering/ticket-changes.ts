import type { Copy } from "@/i18n/copy";
import type { Selection } from "@/catalog/types";
import { minorAmount } from "@/lib/money";
import { selectionLabel } from "@/ordering/price";
import type { Discount, ResolvedEdit, WorkingLine } from "@/ordering/edits";

const ticketCopy = {
  pcs: "pcs",
  spicy: "Spicy",
  regular: "Regular",
  dip: "Dip",
} as Copy;

function formatDiscount(discount: Discount): string {
  if (discount.mode === "percent") {
    const pct = discount.bp / 100;
    return Number.isInteger(pct)
      ? `${pct}%`
      : `${pct.toFixed(2).replace(/\.?0+$/, "")}%`;
  }
  return `${minorAmount(discount.amountMinor)} QAR`;
}

function formatSelection(line: WorkingLine, selection: Selection): string {
  if (!line.kind) return "";
  return selectionLabel(
    {
      kind: line.kind as Parameters<typeof selectionLabel>[0]["kind"],
      freeDips: line.freeDips as Parameters<
        typeof selectionLabel
      >[0]["freeDips"],
      extras: line.extras as Parameters<typeof selectionLabel>[0]["extras"],
    },
    selection,
    "en",
    ticketCopy,
  );
}

/**
 * Turn an order's recorded edits into concise kitchen-readable change lines
 * for the AMENDED ticket's Changes section. Pure: operates only on the
 * snapshot lines and resolved edit list, with no database dependency.
 */
export function describeTicketChanges(
  snapshotLines: readonly WorkingLine[],
  edits: readonly ResolvedEdit[],
): string[] {
  if (edits.length === 0) return [];
  const lines = snapshotLines.map((line) => ({ ...line }));
  const find = (id: string) => lines.find((line) => line.id === id);
  const out: string[] = [];

  for (const edit of edits) {
    if (edit.kind === "add_item") {
      lines.push({ ...edit.line });
      out.push(`Added ${edit.line.quantity} × ${edit.line.name}`);
      continue;
    }
    if (edit.kind === "order_discount") {
      out.push(`Order discount: ${formatDiscount(edit.discount)}`);
      continue;
    }
    const line = find(edit.lineId);
    const label = line?.name ?? "Item";
    if (edit.kind === "void") {
      if (line) line.voided = true;
      out.push(`Removed ${label}`);
    } else if (edit.kind === "qty") {
      const from = line?.quantity;
      if (line) line.quantity = edit.quantity;
      out.push(
        from != null
          ? `Qty ${label}: ${from} → ${edit.quantity}`
          : `Qty ${label}: ${edit.quantity}`,
      );
    } else if (edit.kind === "modifier") {
      const detail = line ? formatSelection(line, edit.selection) : "";
      if (line) {
        line.selection = edit.selection;
        line.unitMinor = edit.unitMinor;
      }
      out.push(
        detail ? `Options ${label}: ${detail}` : `Options updated: ${label}`,
      );
    } else if (edit.kind === "line_price") {
      const from = line ? minorAmount(line.unitMinor) : null;
      if (line) line.unitMinor = edit.unitMinor;
      const to = minorAmount(edit.unitMinor);
      out.push(
        from != null
          ? `Price ${label}: ${from} → ${to} QAR`
          : `Price ${label}: ${to} QAR`,
      );
    } else if (edit.kind === "line_discount") {
      if (line) line.discount = edit.discount;
      out.push(`Discount ${label}: ${formatDiscount(edit.discount)}`);
    } else if (edit.kind === "compliment") {
      if (line) line.compliment = true;
      out.push(`Compliment: ${label}`);
    }
  }
  return out;
}
