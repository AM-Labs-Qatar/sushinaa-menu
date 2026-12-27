import type { DbRow } from "@/cms/sql";
import { formatMinor, minorAmount } from "@/lib/money";
import { formatOrderNumber } from "@/ordering/order-number";
import {
  SETTLEMENT_COPY_BANNER,
  settlementMethodLabel,
} from "@/ordering/print-copies";
import {
  qatarTime,
  receiptBranchPhone,
  receiptReference,
} from "@/ordering/ticket";
import {
  effectiveOrderTenders,
  type TenderLine,
} from "@/ordering/counter-tender";
import {
  applyEdits,
  linesFromSnapshot,
  orderTotals,
  type ResolvedEdit,
} from "@/ordering/edits";
import { nationalPhone } from "@/ordering/checkout/validation";
import { selectionLabel } from "@/ordering/price";
import type { Copy } from "@/i18n/copy";

const copy = {
  pcs: "pcs",
  dip: "Dip",
  spicy: "Spicy",
  regular: "Regular",
} as Copy;

export type SettlementReceiptExtras = {
  receivedMinor?: number;
  changeMinor?: number;
};

export type SettlementReceiptModel = {
  banner: string;
  branchName: string;
  branchPhone: string | null;
  orderNumber: string;
  id: string;
  placed: string;
  settledAt: string;
  cashier: string;
  plate: string;
  phone: string;
  reference: string;
  lines: {
    name: string;
    nameAr: string;
    quantity: number;
    total: string;
    options: string;
    note: string;
    voided: boolean;
  }[];
  subtotal: string;
  discount: string;
  total: string;
  paymentMethod: string;
  paymentAmount: string;
  settlementStatus: string;
  received: string | null;
  changeDue: string | null;
  tenders: string[];
  cardLast4: string | null;
};

export function settlementReceiptModel(
  row: DbRow,
  edits: ResolvedEdit[],
  tenders: TenderLine[],
  extras: SettlementReceiptExtras = {},
  branches?: Parameters<typeof receiptBranchPhone>[1],
): SettlementReceiptModel {
  const snapshot = JSON.parse(String(row.snapshot)) as {
    branchName?: string;
    lines?: Parameters<typeof linesFromSnapshot>[0];
    totalMinor?: number;
  };
  const projected = applyEdits(linesFromSnapshot(snapshot.lines ?? []), edits);
  const totals = orderTotals({
    lines: projected.lines,
    totalMinor: Number(row.total_minor),
  });
  const paymentMethod = String(row.payment_method);
  const paidAt = row.paid_at ? String(row.paid_at) : null;
  const effective = effectiveOrderTenders(
    paymentMethod,
    paidAt,
    Number(row.total_minor),
    tenders,
  );
  const orderNumber = formatOrderNumber(
    row.order_number == null ? "" : Number(row.order_number),
  );
  const card = effective.find((line) => line.kind === "card" && line.cardLast4);
  return {
    banner: SETTLEMENT_COPY_BANNER,
    branchName: snapshot.branchName || "Sushinaa",
    branchPhone: receiptBranchPhone(String(row.branch_id), branches),
    orderNumber,
    id: String(row.id),
    placed: qatarTime(String(row.created_at)),
    settledAt: paidAt
      ? qatarTime(paidAt)
      : qatarTime(String(row.updated_at ?? row.created_at)),
    cashier:
      typeof row.paid_by === "string" && row.paid_by
        ? row.paid_by
        : typeof row.created_by === "string" && row.created_by
          ? row.created_by
          : "—",
    plate: typeof row.car_plate === "string" ? row.car_plate : "",
    phone:
      typeof row.customer_phone === "string" && row.customer_phone
        ? nationalPhone(row.customer_phone)
        : "",
    reference: receiptReference(
      String(row.created_at),
      String(row.branch_id),
      orderNumber || "0",
    ),
    lines: projected.lines.map((line) => ({
      name: line.name,
      nameAr: line.nameAr,
      quantity: line.quantity,
      total: minorAmount(line.voided ? 0 : line.unitMinor * line.quantity),
      options: line.kind
        ? selectionLabel(
            {
              kind: line.kind as never,
              freeDips: line.freeDips as never,
              extras: line.extras as never,
            },
            line.selection,
            "en",
            copy,
          )
        : "",
      note: line.note,
      voided: line.voided,
    })),
    subtotal: minorAmount(totals.subtotalMinor),
    discount: minorAmount(totals.discountMinor),
    total: formatMinor(totals.totalMinor, "en"),
    paymentMethod: settlementMethodLabel(paymentMethod),
    paymentAmount: minorAmount(totals.totalMinor),
    settlementStatus: paidAt ? "Paid" : "Unpaid",
    received:
      extras.receivedMinor != null ? minorAmount(extras.receivedMinor) : null,
    changeDue:
      extras.changeMinor != null ? minorAmount(extras.changeMinor) : null,
    tenders: effective.map((line) => {
      const label = settlementMethodLabel(line.kind);
      const amount = minorAmount(line.amountMinor);
      return line.cardLast4
        ? `${label} ····${line.cardLast4} · ${amount} QAR`
        : `${label} · ${amount} QAR`;
    }),
    cardLast4: card?.cardLast4 ?? null,
  };
}
