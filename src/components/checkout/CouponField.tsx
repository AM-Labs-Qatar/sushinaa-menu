"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { formatQatarDateTime } from "@/lib/datetime";
import { formatMinor } from "@/lib/money";
import {
  forgetRememberedCoupon,
  rememberCoupon,
  rememberedCoupon,
} from "./coupon-link";

export type AppliedCoupon = {
  code: string;
  discountMinor: number;
  totalMinor: number;
  subtotalMinor: number;
};

const COUPON_COPY: Record<string, readonly [string, string]> = {
  INVALID_CODE: ["Enter a valid code.", "أدخل رمزاً صالحاً."],
  NOT_FOUND: ["Code not found.", "الرمز غير موجود."],
  UNAVAILABLE: ["This code cannot be used.", "لا يمكن استخدام هذا الرمز."],
  EXPIRED: ["This code has expired.", "انتهت صلاحية هذا الرمز."],
  NON_POSITIVE: [
    "This code leaves nothing to pay.",
    "هذا الرمز لا يترك مبلغاً للدفع.",
  ],
  CONFLICT: ["This code is already in use.", "هذا الرمز مستخدم حالياً."],
  INVALID_VALUE: ["This code cannot be used.", "لا يمكن استخدام هذا الرمز."],
  EXPIRES_REQUIRED: ["This code cannot be used.", "لا يمكن استخدام هذا الرمز."],
  MIN_ORDER_NOT_MET: [
    "This order is below the code’s minimum.",
    "هذا الطلب أقل من الحد الأدنى لهذا الرمز.",
  ],
  NOT_STARTED: ["This code has not started yet.", "لم يبدأ هذا الرمز بعد."],
  USAGE_LIMIT_REACHED: [
    "This code has reached its usage limit.",
    "وصل هذا الرمز إلى حد الاستخدام.",
  ],
  ALREADY_USED_BY_CUSTOMER: [
    "This code was already used with this phone number.",
    "تم استخدام هذا الرمز مسبقاً بهذا الرقم.",
  ],
  BRANCH_NOT_ELIGIBLE: [
    "This code is not valid at this branch.",
    "هذا الرمز غير صالح في هذا الفرع.",
  ],
  CHANNEL_NOT_ELIGIBLE: [
    "This code is not valid for this kind of order.",
    "هذا الرمز غير صالح لهذا النوع من الطلبات.",
  ],
  PAUSED: ["This code is paused right now.", "هذا الرمز متوقف مؤقتاً."],
};

/** Preview rejections can say how far off the order is or when the code opens. */
export type CouponRejection = {
  code?: unknown;
  shortfallMinor?: unknown;
  startsAt?: unknown;
};

export function knownCouponMessage(
  code: string,
  text: (en: string, ar: string) => string,
  detail: CouponRejection = {},
) {
  if (
    code === "MIN_ORDER_NOT_MET" &&
    typeof detail.shortfallMinor === "number" &&
    Number.isSafeInteger(detail.shortfallMinor)
  ) {
    const short = detail.shortfallMinor;
    return text(
      `Add ${formatMinor(short, "en")} more to use this code.`,
      `أضف ${formatMinor(short, "ar")} لاستخدام هذا الرمز.`,
    );
  }
  if (
    code === "NOT_STARTED" &&
    typeof detail.startsAt === "string" &&
    !Number.isNaN(Date.parse(detail.startsAt))
  ) {
    const at = formatQatarDateTime(detail.startsAt);
    return text(`This code starts on ${at}.`, `يبدأ هذا الرمز في ${at}.`);
  }
  const pair = COUPON_COPY[code];
  return pair ? text(pair[0], pair[1]) : null;
}

/** Validate a coupon preview response against the quoted subtotal: the discount plus the new total must equal it. */
export function readCouponQuote(
  data: { code?: unknown; discountMinor?: unknown; totalMinor?: unknown },
  subtotalMinor: number,
): AppliedCoupon | null {
  const { code, discountMinor, totalMinor } = data;
  if (typeof code !== "string" || code.length < 1 || code.length > 32)
    return null;
  if (typeof discountMinor !== "number" || typeof totalMinor !== "number")
    return null;
  if (!Number.isInteger(discountMinor) || !Number.isInteger(totalMinor))
    return null;
  if (
    discountMinor <= 0 ||
    totalMinor <= 0 ||
    discountMinor + totalMinor !== subtotalMinor
  )
    return null;
  return { code, discountMinor, totalMinor, subtotalMinor };
}

export function CouponField({
  subtotalMinor,
  branchId,
  phone,
  applied,
  text,
  onApplied,
  onPending,
  onRemove,
}: {
  subtotalMinor: number;
  branchId: string;
  /** Checked against one-use-per-customer codes. */
  phone: string;
  applied: AppliedCoupon | null;
  text: (en: string, ar: string) => string;
  onApplied: (quote: AppliedCoupon) => void;
  onPending: (pending: boolean) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  /** The remembered code, subtotal and customer last tried automatically, so a rejection is not retried on every render. */
  const autoTried = useRef("");

  useEffect(() => {
    if (!open || applied) return;
    inputRef.current?.focus();
  }, [open, applied]);

  function failureCopy(data: CouponRejection) {
    const code = typeof data.code === "string" ? data.code : "";
    if (code === "SESSION_REQUIRED")
      return text(
        "Refresh the page, then apply the code.",
        "حدّث الصفحة ثم طبّق الرمز.",
      );
    if (code === "INVALID")
      return text(
        "Check the code and try again.",
        "تحقق من الرمز وحاول مجدداً.",
      );
    return (
      knownCouponMessage(code, text, data) ??
      text("Could not apply that code.", "تعذّر تطبيق هذا الرمز.")
    );
  }

  async function preview(code: string) {
    const quotedSubtotal = subtotalMinor;
    setBusy(true);
    onPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/orders/coupon-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          subtotalMinor: quotedSubtotal,
          branchId,
          phone,
        }),
      });
      const data = (await response.json()) as CouponRejection & {
        discountMinor?: unknown;
        totalMinor?: unknown;
      };
      const quote = readCouponQuote(data, quotedSubtotal);
      if (!response.ok || !quote) {
        if (data.code === "SESSION_REQUIRED") autoTried.current = "";
        setDraft(code);
        setOpen(true);
        setMessage(failureCopy(data));
        return;
      }
      rememberCoupon(quote.code);
      onApplied(quote);
      setOpen(false);
    } catch {
      setMessage(text("Could not apply that code.", "تعذّر تطبيق هذا الرمز."));
    } finally {
      setBusy(false);
      onPending(false);
    }
  }

  const tryRemembered = useEffectEvent(() => {
    if (applied || busy) return;
    const code = rememberedCoupon();
    const attempt = `${code}:${subtotalMinor}:${branchId}:${phone}`;
    if (!code || autoTried.current === attempt) return;
    autoTried.current = attempt;
    void preview(code);
  });

  useEffect(() => {
    tryRemembered();
  }, [applied, busy, subtotalMinor, branchId, phone]);

  function apply(event: React.FormEvent) {
    event.preventDefault();
    const code = draft.trim();
    if (!code || busy) return;
    void preview(code);
  }

  function remove(swap: boolean) {
    forgetRememberedCoupon();
    setDraft("");
    setMessage("");
    setOpen(swap);
    onRemove();
  }

  if (applied) {
    return (
      <div
        className="coupon-field coupon-field-applied"
        role="status"
        aria-live="polite"
      >
        <div className="coupon-applied">
          <span className="coupon-applied-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <circle
                cx="12"
                cy="12"
                r="10"
                fill="currentColor"
                opacity="0.14"
              />
              <path
                d="m7.5 12.2 3 3.1 6-6.4"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="coupon-applied-copy">
            <strong className="coupon-applied-title">
              {text("Coupon applied", "تم تطبيق القسيمة")}
            </strong>
            <span className="coupon-applied-code" dir="ltr">
              {applied.code}
            </span>
          </span>
          <span className="coupon-applied-actions">
            <button
              type="button"
              className="text-action"
              onClick={() => remove(true)}
            >
              {text("Change", "تغيير")}
            </button>
            <button
              type="button"
              className="text-action"
              onClick={() => remove(false)}
            >
              {text("Remove", "إزالة")}
            </button>
          </span>
        </div>
      </div>
    );
  }

  if (!open) {
    return (
      <div className="coupon-field">
        <button
          type="button"
          className="coupon-prompt text-action"
          onClick={() => setOpen(true)}
        >
          {text("Do you have a coupon?", "هل لديك قسيمة؟")}
        </button>
      </div>
    );
  }

  return (
    <form className="coupon-field" onSubmit={apply}>
      <label htmlFor="coupon-code">{text("Coupon code", "رمز القسيمة")}</label>
      <div className="coupon-entry" dir="ltr">
        <input
          ref={inputRef}
          id="coupon-code"
          value={draft}
          maxLength={32}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          disabled={busy}
          aria-invalid={Boolean(message)}
          aria-describedby={message ? "coupon-error" : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setMessage("");
          }}
        />
        <button type="submit" disabled={busy || !draft.trim()}>
          {busy ? text("Checking…", "جارٍ التحقق…") : text("Apply", "تطبيق")}
        </button>
      </div>
      {message && (
        <small id="coupon-error" className="field-error" role="alert">
          {message}
        </small>
      )}
      {message && draft.trim() && (
        <button
          type="button"
          className="text-action coupon-forget"
          onClick={() => remove(false)}
        >
          {text("Remove this code", "إزالة هذا الرمز")}
        </button>
      )}
    </form>
  );
}
