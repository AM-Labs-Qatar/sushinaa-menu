import type { MenuPerformanceRow, LedgerRow } from "./operations-contracts";
import { csvCell } from "./order-export";
import { minorAmount } from "@/lib/money";
import { effectiveOrderTenders, type TenderLine } from "./counter-tender";

/** Percent of total sales, one decimal, or 0 when nothing sold. */
export function sharePercent(part: number, total: number) {
  if (total <= 0 || part <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export function sortMenuPerformance(
  rows: MenuPerformanceRow[],
  sort: "quantity" | "revenue",
) {
  return [...rows].sort((a, b) => {
    const delta =
      sort === "quantity"
        ? b.quantity - a.quantity
        : b.revenueMinor - a.revenueMinor;
    return delta || a.dishId.localeCompare(b.dishId);
  });
}

export function filterMenuPerformance(
  rows: MenuPerformanceRow[],
  opts: { category?: string; zeroSale: boolean },
) {
  return rows.filter(
    (row) =>
      (!opts.category || row.categoryId === opts.category) &&
      (opts.zeroSale || row.quantity > 0),
  );
}

export const LEDGER_CSV_HEADERS = [
  "Period",
  "Orders",
  "Gross sales QAR",
  "Coupon discounts QAR",
  "Voids and refunds QAR",
  "Net sales QAR",
] as const;

export function ledgerPeriodLabel(key: string, hourly: boolean) {
  return hourly ? `${key}:00` : key;
}

/** UTF-8 CSV of the displayed ledger, with a BOM so Excel keeps Arabic labels. */
export function ledgerCsv(rows: LedgerRow[], hourly: boolean) {
  const lines = [LEDGER_CSV_HEADERS.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        ledgerPeriodLabel(row.key, hourly),
        String(row.orders),
        minorAmount(row.grossSalesMinor),
        minorAmount(row.couponDiscountsMinor),
        minorAmount(row.voidsRefundsMinor),
        minorAmount(row.netSalesMinor),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}`;
}

export function splitPaidTenders(
  paymentMethod: string,
  paidAt: string | null,
  totalMinor: number,
  stored: readonly TenderLine[],
) {
  const tenders = effectiveOrderTenders(
    paymentMethod,
    paidAt,
    totalMinor,
    stored,
  );
  let cashMinor = 0;
  let cardSadadMinor = 0;
  if (tenders.length) {
    for (const line of tenders) {
      if (line.kind === "cash") cashMinor += line.amountMinor;
      else cardSadadMinor += line.amountMinor;
    }
    return { cashMinor, cardSadadMinor };
  }
  if (!paidAt || totalMinor <= 0) return { cashMinor: 0, cardSadadMinor: 0 };
  if (paymentMethod === "cash")
    return { cashMinor: totalMinor, cardSadadMinor: 0 };
  if (
    paymentMethod === "card" ||
    paymentMethod === "sadad" ||
    paymentMethod === "sadad_app" ||
    paymentMethod === "mock" ||
    paymentMethod === "pay_at_pickup"
  ) {
    return { cashMinor: 0, cardSadadMinor: totalMinor };
  }
  return { cashMinor: 0, cardSadadMinor: 0 };
}
