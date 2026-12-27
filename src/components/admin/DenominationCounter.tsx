"use client";

import { formatMinor } from "@/lib/money";
import {
  QAR_DENOMINATIONS,
  denominationTotalMinor,
  emptyDenominationBreakdown,
  type DenominationBreakdown,
} from "@/ordering/shift-math";

export type CountMode = "denominations" | "total";

export function quantitiesFromBreakdown(
  breakdown: DenominationBreakdown | null,
): Record<string, string> {
  const empty = emptyDenominationBreakdown();
  const source = breakdown ?? empty;
  const out: Record<string, string> = {};
  for (const face of QAR_DENOMINATIONS)
    out[`${face}`] = String(source[`${face}`] ?? 0);
  return out;
}

export function breakdownFromQuantities(
  quantities: Record<string, string>,
): DenominationBreakdown | null {
  const out = emptyDenominationBreakdown();
  for (const face of QAR_DENOMINATIONS) {
    const raw = (quantities[`${face}`] ?? "0").trim();
    if (!/^\d+$/.test(raw)) return null;
    out[`${face}`] = Number(raw);
  }
  return out;
}

export function DenominationCounter({
  mode,
  quantities,
  totalInput,
  totalLabel,
  disabled,
  lang,
  text,
  onModeChange,
  onQuantitiesChange,
  onTotalChange,
}: {
  mode: CountMode;
  quantities: Record<string, string>;
  totalInput: string;
  totalLabel: string;
  disabled: boolean;
  lang: "en" | "ar";
  text: (en: string, ar: string) => string;
  onModeChange: (mode: CountMode) => void;
  onQuantitiesChange: (quantities: Record<string, string>) => void;
  onTotalChange: (value: string) => void;
}) {
  const breakdown = breakdownFromQuantities(quantities);
  const countedMinor = breakdown ? denominationTotalMinor(breakdown) : null;

  function switchMode(next: CountMode) {
    if (next === mode) return;
    if (next === "total" && countedMinor != null) {
      onTotalChange((countedMinor / 100).toFixed(2));
    }
    onModeChange(next);
  }

  const previousTotal = totalInput.trim();

  return (
    <div className="ops-denomination">
      <div className="ops-shift-actions">
        <button
          type="button"
          className={mode === "denominations" ? "primary" : undefined}
          disabled={disabled}
          onClick={() => switchMode("denominations")}
        >
          {text("Count by denomination", "العد حسب الفئة")}
        </button>
        <button
          type="button"
          className={mode === "total" ? "primary" : undefined}
          disabled={disabled}
          onClick={() => switchMode("total")}
        >
          {text("Enter total instead", "إدخال الإجمالي بدلاً من ذلك")}
        </button>
      </div>

      {mode === "denominations" ? (
        <div className="ops-denomination-grid">
          <div
            className="ops-denomination-row ops-denomination-head"
            aria-hidden="true"
          >
            <span>{text("Note", "الفئة")}</span>
            <span>{text("Qty", "العدد")}</span>
            <span>{text("Amount", "المبلغ")}</span>
          </div>
          {QAR_DENOMINATIONS.map((face) => {
            const qty = quantities[`${face}`] ?? "0";
            const lineMinor = /^\d+$/.test(qty.trim())
              ? Number(qty) * face * 100
              : 0;
            return (
              <label key={face} className="ops-denomination-row">
                <span>{text(`QAR ${face}`, `${face} ر.ق`)}</span>
                <input
                  inputMode="numeric"
                  value={qty}
                  disabled={disabled}
                  aria-label={text(
                    `Quantity of QAR ${face}`,
                    `كمية ${face} ر.ق`,
                  )}
                  onChange={(event) =>
                    onQuantitiesChange({
                      ...quantities,
                      [`${face}`]: event.target.value,
                    })
                  }
                />
                <span dir="ltr">{formatMinor(lineMinor, lang)}</span>
              </label>
            );
          })}
          <p className="ops-denomination-row ops-denomination-total">
            <span>{text("Counted total:", "الإجمالي المعدود:")}</span>
            <strong dir="ltr">
              {countedMinor == null ? "-" : formatMinor(countedMinor, lang)}
            </strong>
          </p>
          {countedMinor === 0 &&
            previousTotal &&
            previousTotal !== "0" &&
            previousTotal !== "0.00" && (
              <p className="ops-shift-meta">
                {text(
                  `Previous total ${previousTotal} QAR. Recount the notes, or enter the total instead.`,
                  `الإجمالي السابق ${previousTotal} ر.ق. أعد عد الأوراق، أو أدخل الإجمالي بدلاً من ذلك.`,
                )}
              </p>
            )}
        </div>
      ) : (
        <label className="staff-tender-reason">
          {totalLabel}
          <input
            className="ops-shift-money"
            inputMode="decimal"
            value={totalInput}
            disabled={disabled}
            onChange={(event) => onTotalChange(event.target.value)}
          />
        </label>
      )}
    </div>
  );
}
