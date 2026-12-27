"use client";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type {
  Coupon,
  CouponChannels,
  CouponKind,
  CouponUsageMode,
} from "@/ordering/coupons/types";
import {
  couponListState,
  type CouponListState,
} from "@/ordering/coupons/evaluate";
import { couponLink } from "@/ordering/coupons/link";
import {
  couponOrderOpen,
  type CouponOrderOpen,
} from "@/ordering/coupons/linked-order";
import { formatMinor } from "@/lib/money";
import {
  formatQatarDateTime,
  isoFromQatarDateTime,
  qatarDateTimeParts,
  qatarEndOfDay,
} from "@/lib/datetime";
import { formatOrderNumber } from "@/ordering/order-number";
import { useLocale } from "@/i18n/locale";
import { useModal } from "./Fields";
import { useNotify } from "./Notices";
import { StatusBadge } from "./StatusBadge";

type Text = (en: string, ar: string) => string;
export type CouponBranch = { slug: string; name: string; nameAr: string };

const STATES: Record<CouponListState, [string, string]> = {
  active: ["Active", "نشط"],
  scheduled: ["Scheduled", "مجدول"],
  paused: ["Paused", "متوقف مؤقتاً"],
  exhausted: ["Exhausted", "مستنفد"],
  expired: ["Expired", "منتهي"],
  held: ["Held", "محجوز"],
  disabled: ["Disabled", "متوقف"],
};

const CHANNELS: Record<Exclude<CouponChannels, "all">, [string, string]> = {
  online: ["Car collection", "استلام بالسيارة"],
  pos: ["Staff POS", "نقطة بيع الموظفين"],
};

type DateParts = { date: string; time: string };

function shownCode(code: string) {
  return /^[A-Z0-9]{8}$/.test(code)
    ? `${code.slice(0, 4)}-${code.slice(4)}`
    : code;
}

function isoFromParts(parts: DateParts) {
  return isoFromQatarDateTime(parts.date, parts.time);
}

function qarText(minor: number | null) {
  return minor == null ? "" : (minor / 100).toFixed(2).replace(/\.00$/, "");
}

function channelsFromChecks(
  carCollection: boolean,
  staffPos: boolean,
): CouponChannels | null {
  if (carCollection && staffPos) return "all";
  if (carCollection) return "online";
  if (staffPos) return "pos";
  return null;
}

const PRESETS: { days: number; en: string; ar: string }[] = [
  { days: 0, en: "Tonight", ar: "الليلة" },
  { days: 1, en: "Tomorrow", ar: "غداً" },
  { days: 7, en: "7 days", ar: "7 أيام" },
  { days: 30, en: "30 days", ar: "30 يوماً" },
];

async function failureCode(response: Response) {
  const body = (await response.json().catch(() => ({}))) as { code?: string };
  return body.code || "save";
}

function couponErrorMessage(error: string, text: Text) {
  if (error === "CONFLICT")
    return text("That code is already in use.", "هذا الرمز مستخدم بالفعل.");
  if (error === "INVALID_CODE")
    return text(
      "Use 4 to 16 letters or digits.",
      "استخدم 4 إلى 16 حرفاً أو رقماً.",
    );
  if (error === "INVALID_VALUE")
    return text(
      "Check the discount, limits and dates.",
      "تحقق من الخصم والحدود والتواريخ.",
    );
  if (error === "EXPIRES_REQUIRED")
    return text("Choose an end date.", "اختر تاريخ الانتهاء.");
  if (error === "ENDS_AFTER_STARTS")
    return text(
      "The end must be after the start.",
      "يجب أن يكون الانتهاء بعد البداية.",
    );
  if (error === "BRANCHES_REQUIRED")
    return text("Choose at least one branch.", "اختر فرعاً واحداً على الأقل.");
  if (error === "CHANNELS_REQUIRED")
    return text("Choose at least one channel.", "اختر قناة واحدة على الأقل.");
  if (error === "load")
    return text("Could not load coupons.", "تعذّر تحميل القسائم.");
  return text("Could not save the coupon.", "تعذّر حفظ القسيمة.");
}

export function CouponsPanel({
  creating,
  onCreating,
  onOpenLinked,
  branches,
}: {
  creating: boolean;
  onCreating: (open: boolean) => void;
  onOpenLinked: (target: CouponOrderOpen) => void;
  branches: CouponBranch[];
}) {
  const { lang } = useLocale();
  const text: Text = (en, ar) => (lang === "ar" ? ar : en);
  const notify = useNotify();
  const [rows, setRows] = useState<Coupon[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Coupon | null>(null);
  const [now, setNow] = useState(() => new Date());

  async function load() {
    const response = await fetch("/api/admin/coupons", { cache: "no-store" });
    if (!response.ok) throw new Error("load");
    setRows((await response.json()) as Coupon[]);
    setNow(new Date());
  }

  useEffect(() => {
    let live = true;
    fetch("/api/admin/coupons", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load");
        const body = (await response.json()) as Coupon[];
        if (live) {
          setRows(body);
          setNow(new Date());
        }
      })
      .catch(() => {
        if (live) {
          setError("load");
          setRows([]);
        }
      });
    return () => {
      live = false;
    };
  }, []);

  function linkedOpen(row: Coupon): CouponOrderOpen | null {
    const orderId = row.redeemedOrderId || row.heldOrderId;
    if (!orderId || !row.orderStatus || !row.orderPaymentMethod) return null;
    return couponOrderOpen({
      orderId,
      status: row.orderStatus,
      paymentMethod: row.orderPaymentMethod,
      paidAt: row.orderPaidAt,
    });
  }

  function usageCell(row: Coupon) {
    if (row.usageMode === "multi") {
      return (
        <>
          <span>
            {row.maxUses == null
              ? row.usesCount
              : text(
                  `${row.usesCount} of ${row.maxUses}`,
                  `${row.usesCount} من ${row.maxUses}`,
                )}
          </span>
          {row.onePerCustomer && (
            <small>{text("Once per customer", "مرة لكل عميل")}</small>
          )}
        </>
      );
    }
    const used = row.status === "held" || row.status === "redeemed" ? 1 : 0;
    const kitchen =
      row.orderNumber != null ? `#${formatOrderNumber(row.orderNumber)}` : null;
    return (
      <>
        <span>{text(`${used} of 1`, `${used} من 1`)}</span>
        {kitchen && (
          <small dir="ltr">
            {text("Order", "الطلب")} {kitchen}
          </small>
        )}
        {row.paymentReference && (
          <small dir="ltr">
            {text("Sadad", "سداد")} {row.paymentReference}
          </small>
        )}
      </>
    );
  }

  function offerCell(row: Coupon) {
    const names = row.branchIds?.map((slug) => {
      const branch = branches.find((item) => item.slug === slug);
      return branch ? text(branch.name, branch.nameAr) : slug;
    });
    return (
      <>
        <span dir="ltr">
          {row.kind === "percent"
            ? `${row.value}%`
            : formatMinor(row.value, lang)}
        </span>
        {row.maxDiscountMinor != null && (
          <small>
            {text("Up to", "حتى")} {formatMinor(row.maxDiscountMinor, lang)}
          </small>
        )}
        {row.minOrderMinor > 0 && (
          <small>
            {text("Minimum order", "الحد الأدنى للطلب")}{" "}
            {formatMinor(row.minOrderMinor, lang)}
          </small>
        )}
        {row.channels !== "all" && (
          <small>{text(...CHANNELS[row.channels])}</small>
        )}
        {names && <small>{names.join(", ")}</small>}
      </>
    );
  }

  function endsCell(row: Coupon) {
    return (
      <>
        <span>
          {row.expiresAt
            ? formatQatarDateTime(row.expiresAt)
            : text("No end date", "بلا تاريخ انتهاء")}
        </span>
        {row.startsAt && row.startsAt > now.toISOString() && (
          <small>
            {text("Starts", "يبدأ")} {formatQatarDateTime(row.startsAt)}
          </small>
        )}
      </>
    );
  }

  async function postCoupon(
    id: string,
    body: Record<string, string>,
    ok: string,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/coupons/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError(await failureCode(response));
        return;
      }
      notify({ tone: "ok", text: ok });
      await load();
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  async function disable(id: string) {
    if (busy) return;
    if (
      !window.confirm(
        text("Disable this unused code?", "إيقاف هذا الرمز غير المستخدم؟"),
      )
    )
      return;
    await postCoupon(id, {}, text("Coupon disabled", "تم إيقاف القسيمة"));
  }

  async function release(id: string) {
    if (busy) return;
    if (
      !window.confirm(
        text(
          "Release this code and cancel its unpaid order?",
          "تحرير هذا الرمز وإلغاء طلبه غير المدفوع؟",
        ),
      )
    )
      return;
    await postCoupon(
      id,
      { action: "release" },
      text("Coupon released", "تم تحرير القسيمة"),
    );
  }

  async function copyLink(code: string) {
    try {
      await navigator.clipboard.writeText(couponLink(code));
      notify({ tone: "ok", text: text("Link copied", "تم نسخ الرابط") });
    } catch {
      notify({
        tone: "error",
        text: text("Could not copy the link.", "تعذّر نسخ الرابط."),
      });
    }
  }

  return (
    <>
      {error && !creating && !editing && (
        <p role="alert" className="staff-error">
          {couponErrorMessage(error, text)}
        </p>
      )}
      <section
        className="users-list coupons-list"
        aria-label={text("Coupons", "القسائم")}
        aria-busy={rows === null || undefined}
      >
        <table>
          <thead>
            <tr>
              <th>{text("Code", "الرمز")}</th>
              <th>{text("Discount", "الخصم")}</th>
              <th>{text("Status", "الحالة")}</th>
              <th>{text("Usage", "الاستخدام")}</th>
              <th>{text("Discounted", "إجمالي الخصم")}</th>
              <th>{text("Sales", "المبيعات")}</th>
              <th>{text("Ends", "الانتهاء")}</th>
              <th>{text("Action", "إجراء")}</th>
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={8}>
                  {text("Loading coupons…", "جارٍ تحميل القسائم…")}
                </td>
              </tr>
            )}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={8}>
                  {text("No coupons yet.", "لا توجد قسائم بعد.")}
                </td>
              </tr>
            )}
            {rows?.map((row) => {
              const open = linkedOpen(row);
              const state = couponListState(row, now);
              const multi =
                row.usageMode === "multi" && row.status !== "disabled";
              return (
                <tr
                  key={row.id}
                  data-disabled={
                    state === "disabled" || state === "expired" || undefined
                  }
                >
                  <td dir="ltr">{shownCode(row.code)}</td>
                  <td className="coupons-stack">{offerCell(row)}</td>
                  <td>
                    <StatusBadge status={state}>
                      {text(...STATES[state])}
                    </StatusBadge>
                  </td>
                  <td className="coupons-stack coupons-num">
                    {usageCell(row)}
                  </td>
                  <td className="coupons-num" dir="ltr">
                    {formatMinor(row.discountedMinor, lang)}
                  </td>
                  <td className="coupons-num" dir="ltr">
                    {formatMinor(row.attributedSalesMinor, lang)}
                  </td>
                  <td className="coupons-stack coupons-num" dir="ltr">
                    {endsCell(row)}
                  </td>
                  <td className="users-access">
                    {multi && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void copyLink(row.code)}
                      >
                        {text("Copy link", "نسخ الرابط")}
                      </button>
                    )}
                    {multi && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setEditing(row)}
                      >
                        {text("Edit", "تعديل")}
                      </button>
                    )}
                    {multi &&
                      (row.pausedAt ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void postCoupon(
                              row.id,
                              { action: "resume" },
                              text("Coupon resumed", "تم استئناف القسيمة"),
                            )
                          }
                        >
                          {text("Resume", "استئناف")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void postCoupon(
                              row.id,
                              { action: "pause" },
                              text("Coupon paused", "تم إيقاف القسيمة مؤقتاً"),
                            )
                          }
                        >
                          {text("Pause", "إيقاف مؤقت")}
                        </button>
                      ))}
                    {row.usageMode === "single" &&
                      row.status === "available" && (
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={() => void disable(row.id)}
                        >
                          {text("Disable", "إيقاف")}
                        </button>
                      )}
                    {row.status === "held" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void release(row.id)}
                      >
                        {text("Release", "تحرير")}
                      </button>
                    )}
                    {open?.section === "orders" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onOpenLinked(open)}
                      >
                        {text("Open order", "فتح الطلب")}
                      </button>
                    )}
                    {open?.section === "payments" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onOpenLinked(open)}
                      >
                        {text("Open payment", "فتح الدفع")}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {creating && (
        <CreateCouponDialog
          text={text}
          branches={branches}
          onClose={() => onCreating(false)}
          onCreated={async () => {
            onCreating(false);
            notify({
              tone: "ok",
              text: text("Coupon created", "تم إنشاء القسيمة"),
            });
            await load();
          }}
        />
      )}
      {editing && (
        <EditCouponDialog
          text={text}
          branches={branches}
          coupon={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            notify({
              tone: "ok",
              text: text("Coupon saved", "تم حفظ القسيمة"),
            });
            await load();
          }}
        />
      )}
    </>
  );
}

/** Rules an admin can set at creation and change later. */
type RulesDraft = {
  maxDiscount: string;
  minOrder: string;
  branchIds: string[];
  carCollection: boolean;
  staffPos: boolean;
  limitUses: boolean;
  maxUses: string;
  onePerCustomer: boolean;
  ends: DateParts;
};

function draftFrom(
  coupon: Coupon | null,
  branches: CouponBranch[],
  limitUses: boolean,
): RulesDraft {
  return {
    maxDiscount: qarText(coupon?.maxDiscountMinor ?? null),
    minOrder: coupon?.minOrderMinor ? qarText(coupon.minOrderMinor) : "",
    branchIds: coupon?.branchIds ?? branches.map((branch) => branch.slug),
    carCollection: coupon ? coupon.channels !== "pos" : true,
    staffPos: coupon ? coupon.channels !== "online" : true,
    limitUses: coupon ? coupon.maxUses != null : limitUses,
    maxUses: coupon?.maxUses != null ? String(coupon.maxUses) : "",
    onePerCustomer: coupon?.onePerCustomer ?? false,
    ends: coupon?.expiresAt
      ? qatarDateTimeParts(coupon.expiresAt)
      : qatarEndOfDay(7),
  };
}

/** Body fields for create and edit, or an error code the form shows before sending. */
function rulesBody(
  draft: RulesDraft,
  kind: CouponKind,
  branches: CouponBranch[],
): { error: string } | { body: Record<string, unknown> } {
  if (!draft.branchIds.length) return { error: "BRANCHES_REQUIRED" };
  const channels = channelsFromChecks(draft.carCollection, draft.staffPos);
  if (!channels) return { error: "CHANNELS_REQUIRED" };
  const expiresAt = isoFromParts(draft.ends);
  if (!expiresAt) return { error: "EXPIRES_REQUIRED" };
  const maxUses = draft.limitUses ? Number(draft.maxUses) : null;
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1))
    return { error: "INVALID_VALUE" };
  return {
    body: {
      maxUses,
      onePerCustomer: draft.onePerCustomer,
      minOrder: draft.minOrder.trim() || null,
      maxDiscount: kind === "percent" ? draft.maxDiscount.trim() || null : null,
      branchIds: branches.every((branch) =>
        draft.branchIds.includes(branch.slug),
      )
        ? null
        : draft.branchIds,
      channels,
      expiresAt,
    },
  };
}

export function CreateCouponDialog({
  text,
  branches,
  onClose,
  onCreated,
  approvalToken,
}: {
  text: Text;
  branches: CouponBranch[];
  onClose: () => void;
  onCreated: () => Promise<void>;
  /** A supervisor approval for a staff creation; sent as a header, never in the body. */
  approvalToken?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [kind, setKind] = useState<CouponKind>("percent");
  const [value, setValue] = useState("");
  const [usageMode, setUsageMode] = useState<CouponUsageMode>("single");
  const [starts, setStarts] = useState<DateParts>(() =>
    qatarDateTimeParts(new Date()),
  );
  const [draft, setDraft] = useState<RulesDraft>(() =>
    draftFrom(null, branches, false),
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(approvalToken ? { "x-supervisor-approval": approvalToken } : {}),
  };

  function chooseMode(mode: CouponUsageMode) {
    setUsageMode(mode);
    setDraft((current) => ({
      ...current,
      onePerCustomer: mode === "multi" ? current.onePerCustomer : false,
    }));
  }

  async function generate() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/coupons", {
        method: "POST",
        headers,
        body: JSON.stringify({ generate: true }),
      });
      if (!response.ok) {
        setError(await failureCode(response));
        return;
      }
      const body = (await response.json()) as { code?: string };
      if (!body.code) {
        setError("save");
        return;
      }
      setCode(body.code);
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const rules = rulesBody(
      usageMode === "single"
        ? { ...draft, limitUses: false, onePerCustomer: false }
        : draft,
      kind,
      branches,
    );
    if ("error" in rules) {
      setError(rules.error);
      return;
    }
    const startsAt = isoFromParts(starts);
    if (!startsAt) {
      setError("INVALID_VALUE");
      return;
    }
    if (String(rules.body.expiresAt) <= startsAt) {
      setError("ENDS_AFTER_STARTS");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/coupons", {
        method: "POST",
        headers,
        body: JSON.stringify({
          code,
          kind,
          value,
          usageMode,
          startsAt,
          ...rules.body,
        }),
      });
      if (!response.ok) {
        setError(await failureCode(response));
        return;
      }
      await onCreated();
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <CouponDialog
      title={text("Create coupon", "إنشاء قسيمة")}
      busy={busy}
      error={error ? couponErrorMessage(error, text) : ""}
      closeLabel={text("Close", "إغلاق")}
      submitLabel={text("Create coupon", "إنشاء القسيمة")}
      onClose={onClose}
      onSubmit={(event) => void create(event)}
    >
      <label className="coupons-code">
        {text("Code", "الرمز")}
        <span className="coupons-code-row">
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            maxLength={32}
            required
          />
          <button type="button" disabled={busy} onClick={() => void generate()}>
            {text("Generate", "توليد")}
          </button>
        </span>
      </label>
      <fieldset className="coupons-expires">
        <legend>{text("Usage", "الاستخدام")}</legend>
        <label className="coupons-check">
          <input
            type="radio"
            name="coupon-usage-mode"
            checked={usageMode === "single"}
            disabled={busy}
            onChange={() => chooseMode("single")}
          />
          {text("Single-use", "استخدام واحد")}
        </label>
        <label className="coupons-check">
          <input
            type="radio"
            name="coupon-usage-mode"
            checked={usageMode === "multi"}
            disabled={busy}
            onChange={() => chooseMode("multi")}
          />
          {text("Multi-use", "استخدام متعدد")}
        </label>
        <p className="admin-hint">
          {usageMode === "single"
            ? text(
                "One redemption, then the code is exhausted.",
                "استخدام واحد، ثم ينتهي الرمز.",
              )
            : text(
                "The code can be redeemed more than once.",
                "يمكن استخدام الرمز أكثر من مرة.",
              )}
        </p>
      </fieldset>
      <div className="coupons-offer-row">
        <label>
          {text("Discount type", "نوع الخصم")}
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value as CouponKind);
              setValue("");
            }}
          >
            <option value="percent">{text("Percent", "نسبة")}</option>
            <option value="amount">{text("Fixed amount", "مبلغ ثابت")}</option>
          </select>
        </label>
        <label>
          {kind === "percent"
            ? text("Percent off", "نسبة الخصم")
            : text("Amount off (QAR)", "قيمة الخصم (ر.ق)")}
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            inputMode={kind === "percent" ? "numeric" : "decimal"}
            autoComplete="off"
            required
          />
        </label>
      </div>
      <RulesFields
        text={text}
        kind={kind}
        draft={draft}
        setDraft={setDraft}
        branches={branches}
        busy={busy}
        usageMode={usageMode}
        starts={starts}
        onStarts={setStarts}
      />
    </CouponDialog>
  );
}

function EditCouponDialog({
  text,
  branches,
  coupon,
  onClose,
  onSaved,
}: {
  text: Text;
  branches: CouponBranch[];
  coupon: Coupon;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<RulesDraft>(() =>
    draftFrom(coupon, branches, false),
  );

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const rules = rulesBody(draft, coupon.kind, branches);
    if ("error" in rules) {
      setError(rules.error);
      return;
    }
    if (coupon.startsAt && String(rules.body.expiresAt) <= coupon.startsAt) {
      setError("ENDS_AFTER_STARTS");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/coupons/${coupon.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "edit", ...rules.body }),
      });
      if (!response.ok) {
        setError(await failureCode(response));
        return;
      }
      await onSaved();
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <CouponDialog
      title={text(
        `Edit ${shownCode(coupon.code)}`,
        `تعديل ${shownCode(coupon.code)}`,
      )}
      busy={busy}
      error={error ? couponErrorMessage(error, text) : ""}
      closeLabel={text("Close", "إغلاق")}
      submitLabel={text("Save changes", "حفظ التغييرات")}
      onClose={onClose}
      onSubmit={(event) => void save(event)}
    >
      <RulesFields
        text={text}
        kind={coupon.kind}
        draft={draft}
        setDraft={setDraft}
        branches={branches}
        busy={busy}
        usageMode={coupon.usageMode}
        legacyNoEnd={coupon.expiresAt === null}
      />
    </CouponDialog>
  );
}

function RulesFields({
  text,
  kind,
  draft,
  setDraft,
  branches,
  busy,
  usageMode = "multi",
  starts,
  onStarts,
  legacyNoEnd = false,
}: {
  text: Text;
  kind: CouponKind;
  draft: RulesDraft;
  setDraft: (update: (current: RulesDraft) => RulesDraft) => void;
  branches: CouponBranch[];
  busy: boolean;
  usageMode?: CouponUsageMode;
  starts?: DateParts;
  onStarts?: (value: DateParts) => void;
  legacyNoEnd?: boolean;
}) {
  const set = <K extends keyof RulesDraft>(key: K, value: RulesDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const single = usageMode === "single";
  return (
    <>
      <div className="coupons-offer-row">
        <label>
          {text(
            "Minimum order subtotal (QAR)",
            "الحد الأدنى لمجموع الطلب (ر.ق)",
          )}
          <input
            value={draft.minOrder}
            onChange={(event) => set("minOrder", event.target.value)}
            inputMode="decimal"
            autoComplete="off"
            placeholder={text("None", "لا يوجد")}
          />
        </label>
        {kind === "percent" && (
          <label>
            {text("Maximum discount (QAR)", "أقصى خصم (ر.ق)")}
            <input
              value={draft.maxDiscount}
              onChange={(event) => set("maxDiscount", event.target.value)}
              inputMode="decimal"
              autoComplete="off"
              placeholder={text("No cap", "بلا حد")}
            />
          </label>
        )}
      </div>
      <fieldset className="coupons-expires">
        <legend>{text("Channel", "القناة")}</legend>
        <div className="coupons-branches">
          <label className="coupons-check">
            <input
              type="checkbox"
              checked={draft.carCollection}
              disabled={busy}
              onChange={(event) => set("carCollection", event.target.checked)}
            />
            {text(...CHANNELS.online)}
          </label>
          <label className="coupons-check">
            <input
              type="checkbox"
              checked={draft.staffPos}
              disabled={busy}
              onChange={(event) => set("staffPos", event.target.checked)}
            />
            {text(...CHANNELS.pos)}
          </label>
        </div>
      </fieldset>
      <fieldset className="coupons-expires">
        <legend>{text("Branches", "الفروع")}</legend>
        <div className="coupons-branches">
          {branches.map((branch) => (
            <label key={branch.slug} className="coupons-check">
              <input
                type="checkbox"
                checked={draft.branchIds.includes(branch.slug)}
                disabled={busy}
                onChange={(event) =>
                  set(
                    "branchIds",
                    event.target.checked
                      ? branches
                          .map((item) => item.slug)
                          .filter(
                            (slug) =>
                              slug === branch.slug ||
                              draft.branchIds.includes(slug),
                          )
                      : draft.branchIds.filter((slug) => slug !== branch.slug),
                  )
                }
              />
              {text(branch.name, branch.nameAr)}
            </label>
          ))}
        </div>
      </fieldset>
      {!single && (
        <fieldset className="coupons-expires">
          <legend>{text("Redemptions", "مرات الاستخدام")}</legend>
          <label className="coupons-check">
            <input
              type="checkbox"
              checked={draft.limitUses}
              disabled={busy}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  limitUses: event.target.checked,
                  maxUses: event.target.checked ? "" : current.maxUses,
                }))
              }
            />
            {text("Cap total redemptions", "تحديد إجمالي مرات الاستخدام")}
          </label>
          {draft.limitUses && (
            <label>
              {text("Total redemptions", "إجمالي مرات الاستخدام")}
              <input
                value={draft.maxUses}
                onChange={(event) => set("maxUses", event.target.value)}
                inputMode="numeric"
                autoComplete="off"
                required
              />
            </label>
          )}
          <label className="coupons-check">
            <input
              type="checkbox"
              checked={draft.onePerCustomer}
              disabled={busy}
              onChange={(event) => set("onePerCustomer", event.target.checked)}
            />
            {text(
              "One redemption per customer phone",
              "استخدام واحد لكل رقم هاتف",
            )}
          </label>
          <p className="admin-hint">
            {text(
              "A counter order with no phone cannot enforce this limit.",
              "طلب المحل بلا رقم هاتف لا يمكنه تطبيق هذا الحد.",
            )}
          </p>
        </fieldset>
      )}
      {starts && onStarts && (
        <fieldset className="coupons-expires">
          <legend>{text("Starts", "البداية")}</legend>
          <DateFields text={text} value={starts} onChange={onStarts} />
        </fieldset>
      )}
      <fieldset className="coupons-expires">
        <legend>{text("Ends", "الانتهاء")}</legend>
        {legacyNoEnd && (
          <p className="admin-hint">
            {text(
              "This older coupon had no end date. Saving will apply the end date shown.",
              "هذه القسيمة القديمة بلا تاريخ انتهاء. الحفظ سيطبّق تاريخ الانتهاء الظاهر.",
            )}
          </p>
        )}
        <div
          className="coupons-expiry-presets"
          role="group"
          aria-label={text("Quick end date", "انتهاء سريع")}
        >
          {PRESETS.map((preset) => (
            <button
              key={preset.days}
              type="button"
              className="coupons-expiry-preset"
              disabled={busy}
              onClick={() => set("ends", qatarEndOfDay(preset.days))}
            >
              {text(preset.en, preset.ar)}
            </button>
          ))}
        </div>
        <DateFields
          text={text}
          value={draft.ends}
          onChange={(ends) => set("ends", ends)}
          minDate={starts?.date}
        />
      </fieldset>
    </>
  );
}

function DateFields({
  text,
  value,
  onChange,
  minDate,
}: {
  text: Text;
  value: DateParts;
  onChange: (value: DateParts) => void;
  minDate?: string;
}) {
  return (
    <div className="coupons-expiry-fields">
      <label>
        {text("Date (Qatar)", "التاريخ (قطر)")}
        <input
          type="date"
          value={value.date}
          min={minDate}
          onChange={(event) => onChange({ ...value, date: event.target.value })}
          required
        />
      </label>
      <label>
        {text("Time (Qatar)", "الوقت (قطر)")}
        <input
          type="time"
          value={value.time}
          onChange={(event) => onChange({ ...value, time: event.target.value })}
          required
        />
      </label>
    </div>
  );
}

function CouponDialog({
  title,
  busy,
  error,
  closeLabel,
  submitLabel,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  busy: boolean;
  error: string;
  closeLabel: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  return (
    <dialog
      ref={ref}
      className="users-dialog coupons-dialog"
      aria-labelledby="coupon-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form onSubmit={onSubmit}>
        <header className="admin-dialog-head">
          <h2 id="coupon-dialog-title">{title}</h2>
          <button type="button" disabled={busy} onClick={onClose}>
            {closeLabel}
          </button>
        </header>
        <div className="admin-dialog-body">
          {error && (
            <p role="alert" className="staff-error">
              {error}
            </p>
          )}
          {children}
        </div>
        <footer className="admin-dialog-foot">
          <button className="primary" type="submit" disabled={busy}>
            {submitLabel}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
