"use client";
import Image from "next/image";
import { useLocale } from "@/i18n/locale";
import { stageTimes } from "@/ordering/operations-time";
import { carBrandName, findCarBrand } from "@/ordering/car-brands";
import { CarBrandLogo } from "@/components/checkout/CarBrandPicker";
import { useAdminClock } from "./OperationsUI";
import { useEffect, useRef, useState } from "react";
import { configuredBranches } from "@/branches/branches";
import { useMenu } from "@/cms/context";
import { strings } from "@/i18n/copy";
import { useNotify } from "./Notices";
import { StatusBadge } from "./StatusBadge";
import {
  closeLiveDetailAfterCollect,
  closeLiveDetailOnRefresh,
} from "@/ordering/live-detail-close";
import {
  allowedTransitions,
  staffStatus,
  staffLabels,
  terminalStatuses,
  type OrderStatus,
} from "@/ordering/status";
import {
  formatSplitShares,
  isCardLast4,
  isCounterPaymentMethod,
  parseCashReceivedMajor,
  parseSplitPortionMajor,
  sanitizeCardLast4Input,
  sanitizeCashMajorInput,
  splitCashReceivedParses,
  tendersForMode,
  type CashReceivedParse,
  type CounterPaymentMethod,
  type SplitPortionKind,
  type SplitPortionParse,
  type SplitShareLabels,
  type SplitTenderInput,
  type TenderLine,
} from "@/ordering/counter-tender";
import { formatOrderArrival, formatQatarDateTime } from "@/lib/datetime";
import { formatMinor } from "@/lib/money";
import { formatOrderNumber } from "@/ordering/order-number";
import { nationalPhone } from "@/ordering/checkout/validation";
import {
  orderTotals,
  editReasonLabel,
  editReasons,
  percentOff,
  type EditReason,
} from "@/ordering/edits";
import { imageFor, selectionLabel } from "@/ordering/price";
import type { Dish } from "@/catalog/types";
import { printClaimError, printErrorCode } from "@/ordering/print-claim-error";
import { printKitchenCopies, printSettlementReceipt } from "./print-ticket";
import { OrderEditPanel } from "./OrderEditPanel";
import { SupervisorPinPrompt } from "./SupervisorPinPrompt";
import {
  cancellationReasons,
  voidNeedsRefundAttestation,
  voidReasonCodes,
  type OrderDetailData,
} from "@/ordering/contracts";
import type { Role } from "@/cms/permissions";
import type { MenuData } from "@/cms/schema";

function spacedPhone(phone: string) {
  const local = nationalPhone(phone);
  return local.length === 8 ? `${local.slice(0, 4)} ${local.slice(4)}` : local;
}
function lineChoices(
  line: OrderDetailData["currentLines"][number],
  menu: MenuData,
  lang: "en" | "ar",
  t: Parameters<typeof selectionLabel>[3],
) {
  const stored = line as OrderDetailData["currentLines"][number] &
    Partial<Pick<Dish, "kind" | "freeDips" | "extras">>;
  const dish = stored.kind
    ? stored
    : menu.dishes.find((item) => item.id === line.dishId);
  if (!dish?.kind) return [];
  return selectionLabel(
    { kind: dish.kind, freeDips: dish.freeDips, extras: dish.extras },
    line.selection,
    lang,
    t,
  )
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);
}

const MODE_BADGE_CLASS: Record<CounterPaymentMethod, string> = {
  cash: "is-cash",
  card: "is-card",
  split: "is-split",
  sadad_app: "is-sadad-app",
};

/** Shared 4-mode tender picker for Collect payment and Correct payment method. */
function TenderModePicker({
  ariaLabel,
  mode,
  busy,
  onSelect,
  text,
}: {
  ariaLabel: string;
  mode: CounterPaymentMethod;
  busy: boolean;
  onSelect: (mode: CounterPaymentMethod) => void;
  text: (en: string, ar?: string) => string;
}) {
  return (
    <div className="staff-tender-modes" role="group" aria-label={ariaLabel}>
      <button
        type="button"
        className="is-cash"
        disabled={busy}
        aria-pressed={mode === "cash"}
        onClick={() => onSelect("cash")}
      >
        {text("Cash", "نقد")}
      </button>
      <button
        type="button"
        className="is-card"
        disabled={busy}
        aria-pressed={mode === "card"}
        onClick={() => onSelect("card")}
      >
        {text("Card", "بطاقة")}
      </button>
      <button
        type="button"
        className="is-split"
        disabled={busy}
        aria-pressed={mode === "split"}
        onClick={() => onSelect("split")}
      >
        {text("Split", "تقسيم")}
      </button>
      <button
        type="button"
        className="is-sadad-app"
        disabled={busy}
        aria-pressed={mode === "sadad_app"}
        onClick={() => onSelect("sadad_app")}
      >
        {text("Sadad Payment", "دفع سداد")}
      </button>
    </div>
  );
}

/** Last 4 digits of the card, shared by the collect and correction panels. */
function CardLast4Field({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="staff-tender-reason">
      {label}
      <input
        inputMode="numeric"
        value={value}
        disabled={disabled}
        maxLength={4}
        autoComplete="off"
        placeholder="1234"
        aria-invalid={value.length > 0 && !isCardLast4(value)}
        onChange={(e) => onChange(sanitizeCardLast4Input(e.target.value))}
      />
    </label>
  );
}

/** One owner for the split-portion hint in the collect and correction panels. */
function splitHintFor(
  parse: SplitPortionParse | null,
  value: string,
  text: (en: string, ar?: string) => string,
): string {
  if (!parse || parse.ok || !value.trim()) return "";
  if (parse.reason === "invalid")
    return text(
      "Enter a valid amount (up to 2 decimals).",
      "أدخل مبلغاً صحيحاً (حتى منزلتين عشريتين).",
    );
  if (parse.reason === "too_small")
    return text(
      "Portion 1 must be more than 0.",
      "يجب أن يكون الجزء ١ أكبر من ٠.",
    );
  return text(
    "Portion 1 must be less than the total so portion 2 can take the rest.",
    "يجب أن يكون الجزء ١ أقل من الإجمالي حتى يأخذ الجزء ٢ الباقي.",
  );
}

/**
 * One owner for a split-tender draft (collect and correction panels each
 * keep one): the portion amount, each portion's method, card last 4 and
 * cash received, plus the parses derived from them. `active` is true while
 * the panel's mode is split; the parse is null otherwise.
 */
function useSplitTenderDraft(
  totalMinor: number | null,
  active: boolean,
  text: (en: string, ar?: string) => string,
) {
  const [portionMajor, setPortionMajor] = useState("");
  const [firstKind, setFirstKind] = useState<SplitPortionKind>("cash");
  const [secondKind, setSecondKind] = useState<SplitPortionKind>("card");
  const [firstLast4, setFirstLast4] = useState("");
  const [secondLast4, setSecondLast4] = useState("");
  const [firstReceived, setFirstReceived] = useState("");
  const [secondReceived, setSecondReceived] = useState("");
  const input: SplitTenderInput = {
    portionMajor,
    firstKind,
    secondKind,
    firstLast4,
    secondLast4,
  };
  const parse =
    totalMinor != null && active
      ? parseSplitPortionMajor(portionMajor, totalMinor)
      : null;
  const shares =
    totalMinor != null && parse?.ok
      ? formatSplitShares(parse.firstMinor, totalMinor)
      : null;
  const hint = splitHintFor(parse, portionMajor, text);
  const receivedParses = splitCashReceivedParses({
    firstReceived,
    secondReceived,
    firstKind,
    secondKind,
    firstMinor: parse?.ok ? parse.firstMinor : undefined,
    secondMinor: parse?.ok ? parse.secondMinor : undefined,
  });
  return {
    input,
    receivedParses,
    setPortionMajor,
    /** Fresh split config: the amount and the per-portion cash received go together. */
    clear() {
      setPortionMajor("");
      setFirstReceived("");
      setSecondReceived("");
    },
    /** Forget both portions' card last 4 digits. */
    clearLast4() {
      setFirstLast4("");
      setSecondLast4("");
    },
    /** Seed kinds and last 4 digits from stored tenders. Cash received is never stored, so it starts empty. */
    seed(tenders: readonly TenderLine[]) {
      const [first, second] = tenders;
      if (first && (first.kind === "cash" || first.kind === "card"))
        setFirstKind(first.kind);
      if (second && (second.kind === "cash" || second.kind === "card"))
        setSecondKind(second.kind);
      setFirstLast4(first?.kind === "card" ? (first.cardLast4 ?? "") : "");
      setSecondLast4(second?.kind === "card" ? (second.cardLast4 ?? "") : "");
      setFirstReceived("");
      setSecondReceived("");
    },
    /** Props for SplitPortionField. */
    field: {
      firstKind,
      secondKind,
      onKindChange: (portion: 0 | 1, kind: SplitPortionKind) => {
        if (portion === 0) setFirstKind(kind);
        else setSecondKind(kind);
      },
      value: portionMajor,
      onChange: setPortionMajor,
      parse,
      shares,
      hint,
      firstLast4,
      secondLast4,
      onLast4Change: (portion: 0 | 1, next: string) => {
        if (portion === 0) setFirstLast4(next);
        else setSecondLast4(next);
      },
      firstReceived,
      secondReceived,
      onReceivedChange: (portion: 0 | 1, next: string) => {
        if (portion === 0) setFirstReceived(next);
        else setSecondReceived(next);
      },
      firstReceivedParse: receivedParses.first,
      secondReceivedParse: receivedParses.second,
    },
  };
}

/**
 * One owner for the split input in the collect and correction panels: the
 * method of each portion, the first portion's amount (the second takes the
 * rest), the last 4 digits of each card portion, and the cash received and
 * change of each cash portion.
 */
function SplitPortionField({
  totalMinor,
  firstKind,
  secondKind,
  onKindChange,
  value,
  onChange,
  busy,
  parse,
  shares,
  hint,
  idPrefix,
  autoFocus,
  text,
  lang,
  firstLast4,
  secondLast4,
  onLast4Change,
  firstReceived,
  secondReceived,
  onReceivedChange,
  firstReceivedParse,
  secondReceivedParse,
}: {
  totalMinor: number;
  firstKind: SplitPortionKind;
  secondKind: SplitPortionKind;
  onKindChange: (portion: 0 | 1, kind: SplitPortionKind) => void;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  parse: SplitPortionParse | null;
  shares: SplitShareLabels | null;
  hint: string;
  idPrefix: string;
  autoFocus?: boolean;
  text: (en: string, ar?: string) => string;
  lang: "en" | "ar";
  firstLast4: string;
  secondLast4: string;
  onLast4Change: (portion: 0 | 1, value: string) => void;
  firstReceived: string;
  secondReceived: string;
  onReceivedChange: (portion: 0 | 1, value: string) => void;
  firstReceivedParse: CashReceivedParse | null;
  secondReceivedParse: CashReceivedParse | null;
}) {
  const kindLabel = (kind: SplitPortionKind) =>
    kind === "cash" ? text("Cash", "نقد") : text("Card", "بطاقة");
  const portionLabel = (portion: 0 | 1) =>
    portion === 0 ? text("Portion 1", "الجزء ١") : text("Portion 2", "الجزء ٢");
  const restMinor = parse?.ok ? parse.secondMinor : totalMinor;
  const halfMajor =
    totalMinor >= 2 ? (Math.floor(totalMinor / 2) / 100).toFixed(2) : "";
  const portionKind = (portion: 0 | 1) =>
    portion === 0 ? firstKind : secondKind;
  const portionLast4 = (portion: 0 | 1) =>
    portion === 0 ? firstLast4 : secondLast4;
  const portionMinor = (portion: 0 | 1) =>
    parse?.ok
      ? portion === 0
        ? parse.firstMinor
        : parse.secondMinor
      : undefined;
  const portionPercent = (portion: 0 | 1) =>
    portion === 0 ? shares?.firstPercent : shares?.secondPercent;
  const portionReceived = (portion: 0 | 1) =>
    portion === 0 ? firstReceived : secondReceived;
  const portionReceivedParse = (portion: 0 | 1) =>
    portion === 0 ? firstReceivedParse : secondReceivedParse;
  const receivedHint = (portion: 0 | 1) => {
    const minor = portionMinor(portion);
    if (minor == null) return "";
    return cashReceivedHintFor(
      portionReceivedParse(portion),
      portionReceived(portion),
      minor,
      text,
      lang,
    );
  };
  return (
    <div className="staff-tender-split">
      {([0, 1] as const).map((portion) => (
        <div key={portion}>
          <div className="staff-tender-split-by">
            <span>{portionLabel(portion)}</span>
            <div
              className="staff-tender-modes"
              role="group"
              aria-label={
                portion === 0
                  ? text("Portion 1 method", "طريقة الجزء ١")
                  : text("Portion 2 method", "طريقة الجزء ٢")
              }
            >
              <button
                type="button"
                className="is-cash"
                disabled={busy}
                aria-pressed={portionKind(portion) === "cash"}
                onClick={() => onKindChange(portion, "cash")}
              >
                {text("Cash", "نقد")}
              </button>
              <button
                type="button"
                className="is-card"
                disabled={busy}
                aria-pressed={portionKind(portion) === "card"}
                onClick={() => onKindChange(portion, "card")}
              >
                {text("Card", "بطاقة")}
              </button>
            </div>
          </div>
          {portion === 0 ? (
            <label>
              {text("Portion 1 amount", "مبلغ الجزء ١")}
              <span className="staff-tender-split-value">
                <input
                  inputMode="decimal"
                  value={value}
                  disabled={busy}
                  autoFocus={autoFocus}
                  placeholder={(totalMinor / 100).toFixed(2)}
                  aria-invalid={Boolean(hint)}
                  aria-describedby={
                    hint ? `${idPrefix}-hint` : `${idPrefix}-card`
                  }
                  onChange={(e) =>
                    onChange(sanitizeCashMajorInput(e.target.value))
                  }
                />
                {halfMajor && (
                  <button
                    type="button"
                    className="staff-tender-split-half"
                    disabled={busy}
                    onClick={() => onChange(halfMajor)}
                  >
                    50 / 50
                  </button>
                )}
              </span>
            </label>
          ) : (
            <p className="staff-tender-split-card">
              {text("Portion 2 amount:", "مبلغ الجزء ٢:")}{" "}
              <bdi dir="ltr">{formatMinor(restMinor, lang)}</bdi>
            </p>
          )}
          {portionKind(portion) === "card" && (
            <CardLast4Field
              label={`${text("Last 4 digits of the card", "آخر ٤ أرقام من البطاقة")} · ${portionLabel(portion)}`}
              value={portionLast4(portion)}
              disabled={busy}
              onChange={(next) => onLast4Change(portion, next)}
            />
          )}
          {portionKind(portion) === "cash" && (
            <CashReceivedField
              label={`${text("Cash received (QAR)", "المبلغ المستلم (ر.ق)")} · ${portionLabel(portion)}`}
              idPrefix={`${idPrefix}-received-${portion + 1}`}
              value={portionReceived(portion)}
              onChange={(next) => onReceivedChange(portion, next)}
              busy={busy}
              parse={portionReceivedParse(portion)}
              hint={receivedHint(portion)}
              text={text}
              lang={lang}
            />
          )}
        </div>
      ))}
      {hint ? (
        <p
          id={`${idPrefix}-hint`}
          className="staff-tender-split-error"
          role="alert"
        >
          {hint}
        </p>
      ) : parse?.ok && shares ? (
        <div id={`${idPrefix}-card`} className="staff-tender-split-summary">
          {([0, 1] as const).map((portion) => (
            <span
              key={portion}
              className={`ops-pay-badge ${portionKind(portion) === "cash" ? "is-cash" : "is-card"}`}
            >
              {portionLabel(portion)} · {kindLabel(portionKind(portion))}{" "}
              <bdi dir="ltr">
                {formatMinor(portionMinor(portion) ?? 0, lang)} (
                {portionPercent(portion)})
              </bdi>
            </span>
          ))}
        </div>
      ) : (
        <p id={`${idPrefix}-card`} className="staff-tender-split-card">
          {text("Remaining (Portion 2):", "المتبقي (الجزء ٢):")}{" "}
          <bdi dir="ltr">{formatMinor(restMinor, lang)}</bdi>
        </p>
      )}
    </div>
  );
}

function cashReceivedHintFor(
  parse: CashReceivedParse | null,
  value: string,
  totalMinor: number,
  text: (en: string, ar?: string) => string,
  lang: "en" | "ar",
): string {
  if (!parse || parse.ok || !value.trim()) return "";
  if (parse.reason === "invalid")
    return text(
      "Enter a valid amount (up to 2 decimals).",
      "أدخل مبلغاً صحيحاً (حتى منزلتين عشريتين).",
    );
  return text(
    `Amount received must be at least ${formatMinor(totalMinor, lang)}.`,
    `يجب أن يكون المبلغ المستلم ${formatMinor(totalMinor, lang)} على الأقل.`,
  );
}

/** Mandatory cash tendered field: manual entry and live change calculation. */
function CashReceivedField({
  label,
  idPrefix,
  value,
  onChange,
  busy,
  parse,
  hint,
  text,
  lang,
  autoFocus,
}: {
  label: string;
  idPrefix: string;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  parse: CashReceivedParse | null;
  hint: string;
  text: (en: string, ar?: string) => string;
  lang: "en" | "ar";
  autoFocus?: boolean;
}) {
  return (
    <div className="staff-tender-cash">
      <label>
        {label}
        <input
          inputMode="decimal"
          value={value}
          disabled={busy}
          autoFocus={autoFocus}
          placeholder="0.00"
          aria-invalid={Boolean(hint)}
          aria-describedby={
            hint
              ? `${idPrefix}-hint`
              : parse?.ok
                ? `${idPrefix}-change`
                : undefined
          }
          onChange={(e) => onChange(sanitizeCashMajorInput(e.target.value))}
        />
      </label>
      {hint ? (
        <p
          id={`${idPrefix}-hint`}
          className="staff-tender-split-error"
          role="alert"
        >
          {hint}
        </p>
      ) : parse?.ok ? (
        <div
          id={`${idPrefix}-change`}
          className="staff-tender-change"
          role="status"
        >
          <span className="staff-tender-change-label">
            {text("Change to return", "الباقي للعميل")}
          </span>
          <strong dir="ltr">{formatMinor(parse.changeMinor, lang)}</strong>
        </div>
      ) : null}
    </div>
  );
}

export function OrderDetail({
  id,
  onBack,
  onChange,
  role,
  menu,
  refreshKey = 0,
  closeOnTerminal = false,
  approvalToken,
}: {
  id: string;
  onBack: () => void;
  onChange: () => void;
  role: Role;
  menu: MenuData;
  refreshKey?: number;
  closeOnTerminal?: boolean;
  approvalToken?: string;
}) {
  const { copy } = useMenu();
  const branches = configuredBranches(menu.branches);
  const { lang } = useLocale();
  const now = useAdminClock();
  const t = strings(lang, copy);
  const text = (en: string, ar?: string) => (lang === "ar" ? (ar ?? en) : en);
  const notify = useNotify();
  const reasons = {
    customer_request: text("Customer request", "طلب العميل"),
    unavailable: text("Item unavailable", "الصنف غير متوفر"),
    duplicate: text("Duplicate order", "طلب مكرر"),
    branch_closed: text("Branch closed", "الفرع مغلق"),
  };
  const voidReasons = {
    duplicate: text("Duplicate order", "طلب مكرر"),
    staff_error: text("Staff error", "خطأ موظف"),
    test_order: text("Test order", "طلب تجريبي"),
    created_in_error: text("Created in error", "أُنشئ بالخطأ"),
    other: text("Other", "أخرى"),
  };
  const [data, setData] = useState<OrderDetailData | null>(null);
  const [error, setError] = useState("");
  const holdCloseForPrintFailure = useRef(false);
  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] =
    useState<(typeof cancellationReasons)[number]>("customer_request");
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] =
    useState<(typeof voidReasonCodes)[number]>("duplicate");
  const [voidNote, setVoidNote] = useState("");
  const [voidRefundHandled, setVoidRefundHandled] = useState(false);
  const [tenderOpen, setTenderOpen] = useState(false);
  const [tenderMode, setTenderMode] = useState<CounterPaymentMethod>("cash");
  const [cashReceivedMajor, setCashReceivedMajor] = useState("");
  const [cardLast4, setCardLast4] = useState("");
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountMode, setDiscountMode] = useState<"percent" | "amount">(
    "percent",
  );
  const [discountRaw, setDiscountRaw] = useState("10");
  const [discountReason, setDiscountReason] = useState<EditReason>("goodwill");
  const [discountNote, setDiscountNote] = useState("");
  const [pinForDiscount, setPinForDiscount] = useState(false);
  const [pinForCancel, setPinForCancel] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [refundReason, setRefundReason] =
    useState<(typeof voidReasonCodes)[number]>("staff_error");
  const [refundNote, setRefundNote] = useState("");
  const [refundHandled, setRefundHandled] = useState(false);
  const [pinForRefund, setPinForRefund] = useState(false);
  const [pinForVoid, setPinForVoid] = useState(false);
  const [correctMode, setCorrectMode] = useState<CounterPaymentMethod>("cash");
  const [correctReason, setCorrectReason] = useState("");
  const [correctCardLast4, setCorrectCardLast4] = useState("");
  const collectSplit = useSplitTenderDraft(
    data?.totalMinor ?? null,
    tenderMode === "split",
    text,
  );
  const correctSplit = useSplitTenderDraft(
    data?.totalMinor ?? null,
    correctMode === "split",
    text,
  );
  async function load() {
    const response = await fetch(`/api/admin/orders/${id}`, {
      cache: "no-store",
      ...(approvalToken
        ? { headers: { "x-supervisor-approval": approvalToken } }
        : {}),
    });
    const body = await response.json();
    if (!response.ok) throw new Error("LOAD_FAILED");
    setData(body);
  }
  useEffect(() => {
    let live = true;
    fetch(`/api/admin/orders/${id}`, {
      cache: "no-store",
      ...(approvalToken
        ? { headers: { "x-supervisor-approval": approvalToken } }
        : {}),
    })
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.code);
        if (live) setData(b);
      })
      .catch(() => live && setError("LOAD_FAILED"));
    return () => {
      live = false;
    };
  }, [id, lang, approvalToken]);
  useEffect(() => {
    if (!refreshKey) return;
    let live = true;
    fetch(`/api/admin/orders/${id}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw Error("LOAD_FAILED");
        const latest = (await response.json()) as OrderDetailData;
        if (!live) return;
        if (
          closeLiveDetailOnRefresh(
            latest.status,
            closeOnTerminal,
            holdCloseForPrintFailure.current,
          )
        ) {
          onBack();
          return;
        }
        setData(latest);
      })
      .catch(() => {
        if (live) setError("LOAD_FAILED");
      });
    return () => {
      live = false;
    };
  }, [id, refreshKey]);
  useEffect(() => {
    if (data?.status !== "accepted") return;
    let stop = false;
    void postStatus("preparing", "accepted")
      .then(async () => {
        if (stop) return;
        await load();
        onChange();
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [data?.status, id]);
  async function sendKitchenPrint(mode: "manual" | "reprint") {
    let claim: Response | undefined;
    for (let attempt = 0; attempt < 2 && !claim; attempt++) {
      try {
        claim = await fetch(`/api/staff/orders/${id}/print`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
      } catch {
        if (attempt === 1) throw new Error("PRINT_FAILED");
      }
    }
    if (!claim) throw new Error("PRINT_FAILED");
    const body = (await claim.json()) as { claimId?: string; code?: string };
    if (!claim.ok || !body.claimId)
      throw new Error(printClaimError(claim.status, body.code));
    await printKitchenCopies(id);
    const done = await fetch(`/api/staff/orders/${id}/print/done`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claimId: body.claimId }),
    });
    if (!done.ok) throw new Error("PRINT_FAILED");
    notify({
      tone: "ok",
      text: text("Ticket sent to print", "تم إرسال التذكرة للطباعة"),
    });
    await load();
    onChange();
  }
  async function sendSettlementPrint(
    mode: "auto" | "manual" | "reprint",
    extras?: { receivedMinor?: number; changeMinor?: number },
    opts?: { refresh?: boolean },
  ) {
    let claim: Response | undefined;
    for (let attempt = 0; attempt < 2 && !claim; attempt++) {
      try {
        claim = await fetch(`/api/staff/orders/${id}/settlement-print`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
      } catch {
        if (attempt === 1) throw new Error("PRINT_FAILED");
      }
    }
    if (!claim) throw new Error("PRINT_FAILED");
    const body = (await claim.json()) as { claimId?: string };
    if (!claim.ok || !body.claimId) throw new Error("PRINT_FAILED");
    await printSettlementReceipt(id, extras);
    const done = await fetch(`/api/staff/orders/${id}/settlement-print/done`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claimId: body.claimId }),
    });
    if (!done.ok) throw new Error("PRINT_FAILED");
    holdCloseForPrintFailure.current = false;
    notify({
      tone: "ok",
      text: text(
        "Payment receipt sent to print",
        "تم إرسال إيصال الدفع للطباعة",
      ),
    });
    if (opts?.refresh === false) onChange();
    else {
      await load();
      onChange();
    }
  }
  function reportSettlementPrintFailure() {
    holdCloseForPrintFailure.current = true;
    setError("SETTLEMENT_PRINT_FAILED");
    notify({
      tone: "error",
      text: text(
        "Unable to print this payment receipt. Please retry.",
        "تعذّرت طباعة إيصال الدفع. يرجى المحاولة مجدداً.",
      ),
      action: {
        label: text("Print payment receipt", "طباعة إيصال الدفع"),
        onClick: () => {
          void printSettlementNow("manual");
        },
      },
      duration: 20000,
    });
  }
  async function printNow(mode: "manual" | "reprint") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await sendKitchenPrint(mode);
    } catch (e) {
      setError(printErrorCode(e));
    } finally {
      setBusy(false);
    }
  }
  async function printSettlementNow(mode: "manual" | "reprint") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await sendSettlementPrint(mode);
    } catch {
      reportSettlementPrintFailure();
    } finally {
      setBusy(false);
    }
  }
  async function postStatus(
    to: OrderStatus,
    expected: string,
    extra: Record<string, unknown> = {},
  ) {
    const response = await fetch(`/api/admin/orders/${id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to, expected, ...extra }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        body.code === "STALE_STATUS"
          ? "STALE_STATUS"
          : body.code === "REFUND_REQUIRED"
            ? "REFUND_REQUIRED"
            : body.code === "APPROVAL_REQUIRED" ||
                body.code === "APPROVAL_INVALID"
              ? body.code
              : "UPDATE_FAILED",
      );
  }
  function tendersForCollect(): TenderLine[] | null {
    if (!data) return null;
    return tendersForMode(
      tenderMode,
      cardLast4,
      data.totalMinor,
      collectSplit.input,
    );
  }

  const cashReceivedParse =
    data && tenderMode === "cash" && data.totalMinor > 0
      ? parseCashReceivedMajor(cashReceivedMajor, data.totalMinor)
      : null;
  const cashReceivedHint = data
    ? cashReceivedHintFor(
        cashReceivedParse,
        cashReceivedMajor,
        data.totalMinor,
        text,
        lang,
      )
    : "";
  const canConfirmCollect = Boolean(
    data &&
    tendersForCollect() &&
    (tenderMode !== "cash" ||
      data.totalMinor === 0 ||
      Boolean(cashReceivedParse?.ok)) &&
    (tenderMode !== "split" || collectSplit.receivedParses.allOk),
  );

  async function change(
    to: OrderStatus,
    extra: Record<string, unknown> = {},
    opts?: { skipTerminalClose?: boolean },
  ): Promise<boolean> {
    if (!data || busy) return false;
    if (to === "completed" && data.tendersRequired && !extra.tenders) {
      setTenderOpen(true);
      setTenderMode("cash");
      collectSplit.clear();
      setCashReceivedMajor("");
      return false;
    }
    setBusy(true);
    setError("");
    try {
      await postStatus(to, data.status, {
        ...(to === "completed" && data.paymentMethod === "pay_at_pickup"
          ? { recordPayment: true }
          : {}),
        ...(to === "cancelled" ? { reason } : {}),
        ...extra,
      });
      let shown: OrderStatus = to;
      if (to === "accepted") {
        await postStatus("preparing", "accepted");
        shown = "preparing";
        void sendKitchenPrint("manual").catch((e) =>
          setError(printErrorCode(e)),
        );
      }
      notify({
        tone: "ok",
        text:
          text("Order updated", "تم تحديث الطلب") +
          ` · ${staffLabels[staffStatus(shown)][lang]}`,
      });
      setCancel(false);
      setTenderOpen(false);
      if (
        !opts?.skipTerminalClose &&
        closeOnTerminal &&
        (terminalStatuses as readonly string[]).includes(to)
      ) {
        onBack();
        onChange();
        return true;
      }
      await load();
      onChange();
      return true;
    } catch (e) {
      setError(
        e instanceof Error && e.message === "STALE_STATUS"
          ? "STALE_STATUS"
          : e instanceof Error && e.message === "PRINT_FAILED"
            ? "PRINT_FAILED"
            : e instanceof Error && e.message === "REFUND_REQUIRED"
              ? "REFUND_REQUIRED"
              : e instanceof Error &&
                  (e.message === "APPROVAL_REQUIRED" ||
                    e.message === "APPROVAL_INVALID")
                ? e.message
                : "UPDATE_FAILED",
      );
      await load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function collectWithTender(tenders?: TenderLine[]) {
    const lines = tenders ?? tendersForCollect();
    if (!lines || (!tenders && !canConfirmCollect)) {
      setError("UPDATE_FAILED");
      return;
    }
    const cashExtras =
      tenderMode === "cash" && cashReceivedParse?.ok
        ? {
            receivedMinor: cashReceivedParse.receivedMinor,
            changeMinor: cashReceivedParse.changeMinor,
          }
        : undefined;
    // Hold Live close before the status change so a refresh cannot dismiss the
    // detail while settlement print is in flight. A failed change clears the hold.
    // Success clears it in sendSettlementPrint.
    holdCloseForPrintFailure.current = true;
    const settled = await change(
      "completed",
      { tenders: lines },
      { skipTerminalClose: true },
    );
    if (!settled) {
      holdCloseForPrintFailure.current = false;
      return;
    }
    try {
      await sendSettlementPrint("auto", cashExtras);
      if (closeLiveDetailAfterCollect(closeOnTerminal, true)) {
        onBack();
        onChange();
      }
    } catch {
      reportSettlementPrintFailure();
    }
  }

  // Discount at collection: one order_discount edit (same shape as the Edit
  // order panel), then collect against the new total. The discount stays in
  // order_edits history, prints on the ticket, and feeds the owed-back math.
  const discountDecimal = Number(discountRaw);
  const discountEdit =
    data &&
    discountOpen &&
    Number.isFinite(discountDecimal) &&
    discountDecimal > 0 &&
    (discountMode === "amount" || discountDecimal <= 100)
      ? discountMode === "percent"
        ? { mode: "percent" as const, bp: Math.round(discountDecimal * 100) }
        : {
            mode: "amount" as const,
            amountMinor: Math.round(discountDecimal * 100),
          }
      : null;
  const discountOff =
    discountEdit && data
      ? discountEdit.mode === "percent"
        ? percentOff(data.totalMinor, discountEdit.bp)
        : discountEdit.amountMinor
      : 0;
  const discountValid =
    discountEdit != null &&
    data != null &&
    discountOff > 0 &&
    discountOff <= data.totalMinor;

  async function applyDiscount(approvalToken?: string) {
    if (!data || busy || !discountEdit || !discountValid) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${id}/edits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "order_discount",
          ...discountEdit,
          reasonCode: discountReason,
          ...(discountNote.trim() ? { note: discountNote.trim() } : {}),
          ...(approvalToken ? { approvalToken } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          body.code === "STALE_STATUS"
            ? "STALE_STATUS"
            : body.code === "BELOW_ZERO"
              ? "BELOW_ZERO"
              : body.code === "APPROVAL_REQUIRED" ||
                  body.code === "APPROVAL_INVALID"
                ? body.code
                : "UPDATE_FAILED",
        );
      notify({ tone: "ok", text: text("Discount applied", "تم تطبيق الخصم") });
      setDiscountOpen(false);
      setDiscountRaw("10");
      setDiscountMode("percent");
      setDiscountReason("goodwill");
      setDiscountNote("");
      collectSplit.clear();
      setCashReceivedMajor("");
      setCardLast4("");
      await load();
      onChange();
    } catch (e) {
      setError(
        e instanceof Error &&
          (e.message === "STALE_STATUS" ||
            e.message === "BELOW_ZERO" ||
            e.message === "APPROVAL_REQUIRED" ||
            e.message === "APPROVAL_INVALID")
          ? e.message
          : "UPDATE_FAILED",
      );
      await load();
    } finally {
      setBusy(false);
    }
  }

  function requestDiscount() {
    if (!discountValid) return;
    if (role === "admin") {
      void applyDiscount();
      return;
    }
    setPinForDiscount(true);
  }

  function tendersForCorrection(): TenderLine[] | null {
    if (!data) return null;
    return tendersForMode(
      correctMode,
      correctCardLast4,
      data.totalMinor,
      correctSplit.input,
    );
  }

  /** One owner for the correction gate: tenders, a reason, and received cash for every cash portion. */
  const canConfirmCorrection = Boolean(
    tendersForCorrection() &&
    correctReason.trim() &&
    (correctMode !== "split" || correctSplit.receivedParses.allOk),
  );

  function currentCardLast4(): string {
    return data?.tenders.find((t) => t.kind === "card")?.cardLast4 ?? "";
  }

  function tenderKindLabel(kind: CounterPaymentMethod) {
    if (kind === "cash") return text("Cash", "نقد");
    if (kind === "card") return text("Card", "بطاقة");
    if (kind === "split") return text("Split", "تقسيم");
    return text("Sadad Payment", "دفع سداد");
  }

  function tenderLabel(t: TenderLine) {
    return `${tenderKindLabel(t.kind)} ${formatMinor(t.amountMinor, lang)}${t.cardLast4 ? ` ····${t.cardLast4}` : ""}`;
  }

  async function correctPayment() {
    if (!data || busy) return;
    const lines = tendersForCorrection();
    if (!lines || !canConfirmCorrection) {
      setError("UPDATE_FAILED");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${id}/payment-method`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenders: lines, reason: correctReason.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          body.code === "STALE_STATUS" ? "STALE_STATUS" : "UPDATE_FAILED",
        );
      notify({
        tone: "ok",
        text: text("Payment method corrected", "تم تصحيح طريقة الدفع"),
      });
      setCorrectMode("cash");
      correctSplit.clear();
      setCorrectReason("");
      setCorrectCardLast4("");
      correctSplit.clearLast4();
      await load();
      onChange();
    } catch (e) {
      setError(
        e instanceof Error && e.message === "STALE_STATUS"
          ? "STALE_STATUS"
          : "UPDATE_FAILED",
      );
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function voidInvoice(approvalToken?: string) {
    if (!data || busy) return;
    if (voidReason === "other" && !voidNote.trim()) {
      setError("UPDATE_FAILED");
      return;
    }
    const needsRefundAttestation = voidNeedsRefundAttestation(data);
    if (needsRefundAttestation && !voidRefundHandled) {
      setError("REFUND_REQUIRED");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${id}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: voidReason,
          note: voidNote.trim() || undefined,
          refundHandled: needsRefundAttestation ? true : undefined,
          ...(approvalToken ? { approvalToken } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          body.code === "STALE_STATUS"
            ? "STALE_STATUS"
            : body.code === "REFUND_REQUIRED"
              ? "REFUND_REQUIRED"
              : "UPDATE_FAILED",
        );
      notify({ tone: "ok", text: text("Invoice voided", "تم إلغاء الفاتورة") });
      setVoiding(false);
      setVoidReason("duplicate");
      setVoidNote("");
      setVoidRefundHandled(false);
      await load();
      onChange();
    } catch (e) {
      setError(
        e instanceof Error &&
          (e.message === "STALE_STATUS" || e.message === "REFUND_REQUIRED")
          ? e.message
          : "UPDATE_FAILED",
      );
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function settleCashBack(adjustmentId: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/admin/orders/${id}/adjustments/${adjustmentId}/settle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok) throw new Error("UPDATE_FAILED");
      notify({
        tone: "ok",
        text: text("Cash return recorded", "تم تسجيل إرجاع النقد"),
      });
      await load();
      onChange();
    } catch {
      setError("UPDATE_FAILED");
    } finally {
      setBusy(false);
    }
  }
  const branch = branches.find((b) => b.slug === data?.branchId);
  const storedCoupon = data?.snapshot.coupon;
  const coupon =
    storedCoupon &&
    storedCoupon.code &&
    Number.isSafeInteger(storedCoupon.discountMinor) &&
    storedCoupon.discountMinor > 0
      ? storedCoupon
      : null;
  const subtotalMinor =
    data && coupon
      ? orderTotals({ lines: data.currentLines, totalMinor: data.totalMinor })
          .subtotalMinor
      : null;
  const times = data ? stageTimes(data, now) : null;
  const timingBits = times
    ? (
        [
          [text("Accept", "قبول"), times.acceptance],
          [text("Prep", "تحضير"), times.preparation],
          [text("Collect", "استلام"), times.collection],
        ] as const
      )
        .filter(([, value]) => value != null)
        .map(([label, value]) => `${label} ${value}${text("m", "د")}`)
    : [];
  const timingLine = timingBits.join(" · ");
  const branchName = branch
    ? lang === "ar"
      ? branch.nameAr
      : branch.name
    : "";
  return (
    <section className="staff-order-detail" aria-busy={busy}>
      <button type="button" className="ops-detail-back" onClick={onBack}>
        ← {text("Back to orders", "العودة إلى الطلبات")}
      </button>
      {error && (
        <p role="alert" className="staff-error">
          {error === "STALE_STATUS"
            ? text(
                "Another team member updated this order. The latest status is shown.",
                "حدّث موظف آخر هذا الطلب. تظهر الحالة الأحدث الآن.",
              )
            : error === "LOAD_FAILED"
              ? text(
                  "Unable to load order. Please retry.",
                  "تعذّر تحميل الطلب. يرجى المحاولة مجدداً.",
                )
              : error === "PRINT_FAILED"
                ? text(
                    "Unable to print this ticket. Please retry.",
                    "تعذّرت طباعة التذكرة. يرجى المحاولة مجدداً.",
                  )
                : error === "PRINT_IN_PROGRESS"
                  ? text(
                      "Printing already in progress on another device, wait a moment",
                      "الطباعة جارية بالفعل على جهاز آخر، انتظر قليلاً",
                    )
                  : error === "SETTLEMENT_PRINT_FAILED"
                    ? text(
                        "Unable to print this payment receipt. Please retry.",
                        "تعذّرت طباعة إيصال الدفع. يرجى المحاولة مجدداً.",
                      )
                    : error === "REFUND_REQUIRED"
                      ? text(
                          "Refund the Sadad payment first, then void this invoice.",
                          "استرد دفعة سداد أولاً، ثم ألغِ الفاتورة.",
                        )
                      : error === "BELOW_ZERO"
                        ? text(
                            "That discount is larger than the amount due.",
                            "هذا الخصم أكبر من المبلغ المستحق.",
                          )
                        : error === "APPROVAL_REQUIRED" ||
                            error === "APPROVAL_INVALID"
                          ? text(
                              "Ask a supervisor to approve this first.",
                              "اطلب من المشرف الموافقة أولاً.",
                            )
                          : text(
                              "Unable to update this order. Please retry.",
                              "تعذّر تحديث الطلب. يرجى المحاولة مجدداً.",
                            )}
        </p>
      )}
      {data && (
        <>
          <header className="ops-detail-heading">
            <div className="ops-detail-title">
              <h2 dir="ltr">
                #{formatOrderNumber(data.orderNumber)} ·{" "}
                {data.currentLines.reduce((n, l) => n + l.quantity, 0)}{" "}
                {text("item(s)", "صنف")} ·{" "}
                {data.orderSurface === "staff"
                  ? text("Staff POS", "نقطة بيع الموظفين")
                  : text("Car collection", "استلام بالسيارة")}
              </h2>
              <StatusBadge status={staffStatus(data.status)}>
                {staffLabels[staffStatus(data.status)][lang]}
              </StatusBadge>
            </div>
            <p className="ops-detail-sub">
              {[branchName, timingLine].filter(Boolean).join(" · ")}
            </p>
            {data.arrivedAt && (
              <p className="ops-arrived-banner" role="status">
                {text("Customer has arrived for pickup", "وصل العميل للاستلام")}
              </p>
            )}
            {data.voidedAt && (
              <div className="staff-void-banner" role="status">
                <div className="staff-void-banner-head">
                  <span>{text("Voided invoice", "فاتورة ملغاة")}</span>
                </div>
                <p className="staff-void-banner-meta">
                  <span>
                    <strong>{text("Reason:", "السبب:")}</strong>{" "}
                    {voidReasons[data.voidReason as keyof typeof voidReasons] ||
                      data.voidReason ||
                      ""}
                  </span>
                  {data.voidNote && (
                    <span>
                      <strong>{text("Note:", "ملاحظة:")}</strong>{" "}
                      {data.voidNote}
                    </span>
                  )}
                  <span>
                    <strong>{text("Date:", "التاريخ:")}</strong>{" "}
                    {formatQatarDateTime(data.voidedAt)}
                  </span>
                </p>
              </div>
            )}
          </header>
          <section
            className="kitchen-actions-band ops-detail-actions-top"
            aria-label={text("Actions", "إجراءات")}
          >
            <div className="staff-action-bar">
              <div className="staff-action-main">
                {(data.status === "placed" || data.status === "paid") &&
                  !data.voidedAt && (
                    <button
                      type="button"
                      className="primary accept-order staff-action-slot"
                      disabled={busy}
                      onClick={() => void change("accepted")}
                    >
                      {text("Accept order", "قبول الطلب")}
                    </button>
                  )}
                {data.status === "preparing" && !data.voidedAt && (
                  <button
                    type="button"
                    className="primary accept-order staff-action-slot"
                    disabled={busy}
                    onClick={() => void change("ready")}
                  >
                    {text("Mark ready", "جاهز")}
                  </button>
                )}
                {data.tendersRequired && !tenderOpen && !data.voidedAt && (
                  <button
                    type="button"
                    className="primary accept-order staff-action-slot"
                    disabled={busy}
                    onClick={() => {
                      setTenderOpen(true);
                      setTenderMode("cash");
                      collectSplit.clear();
                      setCashReceivedMajor("");
                      setCardLast4("");
                      setDiscountOpen(false);
                      setDiscountRaw("10");
                      setDiscountMode("percent");
                      setDiscountReason("goodwill");
                      setDiscountNote("");
                    }}
                  >
                    {text("Collect payment", "تحصيل الدفع")} ·{" "}
                    <span dir="ltr">{formatMinor(data.totalMinor, lang)}</span>
                  </button>
                )}
                {!data.tendersRequired &&
                  data.status === "ready" &&
                  data.paymentMethod === "pay_at_pickup" &&
                  !data.voidedAt && (
                    <button
                      type="button"
                      className="primary accept-order staff-action-slot"
                      disabled={busy}
                      onClick={() => void change("completed")}
                    >
                      {text("Mark paid & collected", "تأكيد الدفع والاستلام")}
                    </button>
                  )}
                {!data.tendersRequired &&
                  data.status === "ready" &&
                  Boolean(data.paidAt) &&
                  !data.voidedAt && (
                    <button
                      type="button"
                      className="primary accept-order staff-action-slot"
                      disabled={busy}
                      onClick={() => void change("completed")}
                    >
                      {staffLabels.collected[lang]}
                    </button>
                  )}
                {tenderOpen && data.tendersRequired && (
                  <div
                    className="staff-tender-panel"
                    role="group"
                    aria-label={text("Collect payment", "تحصيل الدفع")}
                  >
                    <div className="staff-tender-due">
                      <span>{text("Amount due", "المبلغ المستحق")}</span>
                      <strong dir="ltr">
                        {formatMinor(data.totalMinor, lang)}
                      </strong>
                    </div>
                    {data.totalMinor === 0 ? (
                      <div className="staff-tender-modes">
                        <button
                          type="button"
                          className="staff-tender-pay"
                          disabled={busy}
                          onClick={() => void collectWithTender([])}
                        >
                          {text("Collect (nothing due)", "تحصيل (لا مستحق)")}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setTenderOpen(false)}
                        >
                          {text("Back", "رجوع")}
                        </button>
                      </div>
                    ) : (
                      <>
                        {!discountOpen && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setDiscountOpen(true)}
                          >
                            {text("Add discount", "إضافة خصم")}
                          </button>
                        )}
                        {discountOpen ? (
                          <div>
                            <div
                              className="admin-tabs"
                              role="tablist"
                              aria-label={text("Discount", "خصم")}
                            >
                              <button
                                type="button"
                                role="tab"
                                aria-selected={discountMode === "percent"}
                                onClick={() => setDiscountMode("percent")}
                              >
                                {text("Percent", "نسبة")}
                              </button>
                              <button
                                type="button"
                                role="tab"
                                aria-selected={discountMode === "amount"}
                                onClick={() => setDiscountMode("amount")}
                              >
                                {text("Amount", "مبلغ")}
                              </button>
                            </div>
                            <label className="staff-tender-reason">
                              {discountMode === "percent"
                                ? text("Percent", "نسبة")
                                : text("Amount (QAR)", "المبلغ (ر.ق)")}
                              <input
                                inputMode="decimal"
                                value={discountRaw}
                                disabled={busy}
                                onChange={(e) => setDiscountRaw(e.target.value)}
                              />
                            </label>
                            <label className="staff-tender-reason">
                              {text("Reason", "السبب")}
                              <select
                                value={discountReason}
                                disabled={busy}
                                onChange={(e) =>
                                  setDiscountReason(
                                    e.target.value as EditReason,
                                  )
                                }
                              >
                                {editReasons.map((code) => (
                                  <option key={code} value={code}>
                                    {editReasonLabel(code, lang)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="staff-tender-reason">
                              {text("Note (optional)", "ملاحظة (اختياري)")}
                              <input
                                value={discountNote}
                                disabled={busy}
                                maxLength={140}
                                onChange={(e) =>
                                  setDiscountNote(e.target.value)
                                }
                              />
                            </label>
                            {discountValid && (
                              <p className="staff-tender-confirm-line">
                                {text("New total", "الإجمالي الجديد")}{" "}
                                <span dir="ltr">
                                  {formatMinor(
                                    data.totalMinor - discountOff,
                                    lang,
                                  )}
                                </span>
                              </p>
                            )}
                            {!discountValid && discountRaw.trim() && (
                              <p
                                className="staff-tender-split-error"
                                role="alert"
                              >
                                {text(
                                  "That discount is larger than the amount due.",
                                  "هذا الخصم أكبر من المبلغ المستحق.",
                                )}
                              </p>
                            )}
                            <div className="staff-tender-modes">
                              <button
                                type="button"
                                className="staff-tender-pay"
                                disabled={busy || !discountValid}
                                onClick={() => void requestDiscount()}
                              >
                                {text("Apply discount", "تطبيق الخصم")}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setDiscountOpen(false)}
                              >
                                {text("Back", "رجوع")}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <TenderModePicker
                              ariaLabel={text("Payment method", "طريقة الدفع")}
                              mode={tenderMode}
                              busy={busy}
                              onSelect={(nextMode) => {
                                setTenderMode(nextMode);
                                setCashReceivedMajor("");
                                if (nextMode === "split") collectSplit.clear();
                              }}
                              text={text}
                            />
                            {tenderMode === "cash" && (
                              <CashReceivedField
                                label={text(
                                  "Amount received (QAR)",
                                  "المبلغ المستلم (ر.ق)",
                                )}
                                idPrefix="staff-tender-cash"
                                value={cashReceivedMajor}
                                onChange={setCashReceivedMajor}
                                busy={busy}
                                parse={cashReceivedParse}
                                hint={cashReceivedHint}
                                text={text}
                                lang={lang}
                                autoFocus
                              />
                            )}
                            {tenderMode === "split" && (
                              <SplitPortionField
                                totalMinor={data.totalMinor}
                                {...collectSplit.field}
                                busy={busy}
                                idPrefix="staff-tender-split"
                                autoFocus
                                text={text}
                                lang={lang}
                              />
                            )}
                            {tenderMode === "card" && (
                              <CardLast4Field
                                label={text(
                                  "Last 4 digits of the card",
                                  "آخر ٤ أرقام من البطاقة",
                                )}
                                value={cardLast4}
                                disabled={busy}
                                onChange={setCardLast4}
                              />
                            )}
                            <div className="staff-tender-confirm-line">
                              <span dir="ltr">
                                #{formatOrderNumber(data.orderNumber)}
                              </span>
                              <span dir="ltr">
                                {formatMinor(data.totalMinor, lang)}
                              </span>
                              <span
                                className={`ops-pay-badge ${MODE_BADGE_CLASS[tenderMode]}`}
                              >
                                {tenderKindLabel(tenderMode)}
                              </span>
                            </div>
                            <div className="staff-tender-modes">
                              <button
                                type="button"
                                className="staff-tender-pay"
                                disabled={busy || !canConfirmCollect}
                                onClick={() => void collectWithTender()}
                              >
                                {text("Confirm", "تأكيد")}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setTenderOpen(false)}
                              >
                                {text("Back", "رجوع")}
                              </button>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="staff-action-tools">
                {!data.voidedAt && (
                  <button
                    type="button"
                    className="ticket-print"
                    disabled={busy}
                    onClick={() =>
                      void printNow(data.printCount > 0 ? "reprint" : "manual")
                    }
                  >
                    {text(
                      data.printCount > 0 ? "Reprint ticket" : "Print ticket",
                      data.printCount > 0
                        ? "إعادة طباعة التذكرة"
                        : "طباعة التذكرة",
                    )}
                  </button>
                )}
                {!data.voidedAt && data.paidAt && (
                  <button
                    type="button"
                    className="ticket-print"
                    disabled={busy}
                    onClick={() =>
                      void printSettlementNow(
                        data.settlementPrintedAt ? "reprint" : "manual",
                      )
                    }
                  >
                    {text(
                      data.settlementPrintedAt
                        ? "Reprint payment receipt"
                        : "Print payment receipt",
                      data.settlementPrintedAt
                        ? "إعادة طباعة إيصال الدفع"
                        : "طباعة إيصال الدفع",
                    )}
                  </button>
                )}
                {!data.voidedAt &&
                  allowedTransitions(data.status, data.paidAt).includes(
                    "refunded",
                  ) &&
                  (role === "admin" || data.status === "completed") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRefunding(true)}
                    >
                      {text("Refund", "استرداد")}
                    </button>
                  )}
                {!data.voidedAt &&
                  allowedTransitions(data.status, data.paidAt).includes(
                    "cancelled",
                  ) && (
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => setCancel(true)}
                    >
                      {text("Cancel", "إلغاء")}
                    </button>
                  )}
                {!data.voidedAt &&
                  data.status !== "cancelled" &&
                  (role === "admin" || data.status === "completed") && (
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => setVoiding(true)}
                    >
                      {text("Void invoice", "إلغاء الفاتورة")}
                    </button>
                  )}
              </div>
            </div>
          </section>
          <article className="kitchen-sheet">
            <section className="kitchen-who staff-detail-head">
              <h3>{text("Collection details", "بيانات الاستلام")}</h3>
              <dl className="kitchen-facts">
                {data.orderSurface !== "staff" && (
                  <div>
                    <dt>{text("Name", "الاسم")}</dt>
                    <dd>{data.customer.name || "—"}</dd>
                  </div>
                )}
                {(data.orderSurface !== "staff" || data.customer.phone) && (
                  <div>
                    <dt>{text("Phone", "الجوال")}</dt>
                    <dd dir="ltr">
                      {nationalPhone(data.customer.phone).length === 8 ? (
                        <a
                          className="ops-customer-call"
                          href={`tel:+974${nationalPhone(data.customer.phone)}`}
                        >
                          {spacedPhone(data.customer.phone)}
                        </a>
                      ) : (
                        spacedPhone(data.customer.phone) || "—"
                      )}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{text("Plate", "اللوحة")}</dt>
                  <dd dir="ltr">{data.customer.plate}</dd>
                </div>
                <div>
                  <dt>{text("Payment", "الدفع")}</dt>
                  <dd>
                    <span
                      className={`ops-pay-badge ${
                        !data.paidAt
                          ? "is-pickup"
                          : data.paymentMethod in MODE_BADGE_CLASS
                            ? MODE_BADGE_CLASS[
                                data.paymentMethod as CounterPaymentMethod
                              ]
                            : "is-paid"
                      }`}
                    >
                      {data.paidAt
                        ? data.paymentMethod === "cash"
                          ? text("Cash collected", "تم نقداً")
                          : data.paymentMethod === "card"
                            ? text("Card collected", "تم بالبطاقة")
                            : data.paymentMethod === "split"
                              ? text("Split collected", "تم مقسّماً")
                              : data.paymentMethod === "sadad_app"
                                ? text("Sadad Payment", "دفع سداد")
                                : text("Paid", "مدفوع")
                        : data.tendersRequired
                          ? text("Pay at counter", "الدفع عند الكاونتر")
                          : data.paymentMethod === "pay_at_pickup"
                            ? text("Pay at pickup", "الدفع عند الاستلام")
                            : text("Unpaid", "غير مدفوع")}
                    </span>
                    {data.tenders.length > 0 && (
                      <small>{data.tenders.map(tenderLabel).join(" · ")}</small>
                    )}
                  </dd>
                </div>
                {data.createdBy && (
                  <div>
                    <dt>{text("Created by", "أنشأه")}</dt>
                    <dd>{data.createdBy}</dd>
                  </div>
                )}
                {data.orderSurface !== "staff" &&
                  (data.customer.colour ||
                    data.customer.brand ||
                    data.customer.car) && (
                    <div className="ops-fact-vehicle">
                      <dt>{text("Vehicle", "السيارة")}</dt>
                      <dd>
                        <span className="ops-detail-car">
                          <CarBrandLogo
                            brand={findCarBrand(data.brandId ?? "")}
                          />
                          <span>
                            {[
                              data.customer.colour,
                              carBrandName(data.brandId ?? "", lang) ||
                                data.customer.brand,
                              data.customer.car,
                            ]
                              .filter(Boolean)
                              .join(" ")}
                          </span>
                        </span>
                      </dd>
                    </div>
                  )}
                {now > 0 && (
                  <div>
                    <dt>{text("Arrived at", "وصل في")}</dt>
                    <dd
                      className="ops-order-arrival"
                      dir={lang === "ar" ? undefined : "ltr"}
                    >
                      {formatOrderArrival(data.createdAt, now, lang, "detail")}
                    </dd>
                  </div>
                )}
                {data.customer.instructions && (
                  <div className="ops-fact-wide">
                    <dt>{text("Instructions", "التعليمات")}</dt>
                    <dd>{data.customer.instructions}</dd>
                  </div>
                )}
              </dl>
            </section>
            <section className="kitchen-order">
              <h3>{text("Order details", "تفاصيل الطلب")}</h3>
              <ul className="kitchen-items">
                {data.currentLines.map((line) => {
                  const choices = lineChoices(line, menu, lang, t);
                  const dish = menu.dishes.find((d) => d.id === line.dishId);
                  return (
                    <li key={line.id} data-voided={line.voided || undefined}>
                      {dish && (
                        <Image
                          className="ops-detail-food"
                          src={imageFor(dish, line.selection)}
                          alt=""
                          width={54}
                          height={54}
                          unoptimized
                        />
                      )}
                      <p className="kitchen-item">
                        <span>
                          {line.quantity} ×{" "}
                          {lang === "ar" ? line.nameAr || line.name : line.name}
                        </span>
                        <span dir="ltr">
                          {line.compliment
                            ? text("Comp", "هدية")
                            : formatMinor(line.unitMinor * line.quantity, lang)}
                        </span>
                      </p>
                      {choices.length > 0 && (
                        <p className="kitchen-detail">
                          <span>{text("Choices", "الخيارات")}</span>
                          <span>{choices.join(", ")}</span>
                        </p>
                      )}
                      {line.note && (
                        <p className="kitchen-detail">
                          <span>{text("Note", "ملاحظة")}</span>
                          <span>{line.note}</span>
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
              {coupon && subtotalMinor != null && (
                <>
                  <p className="kitchen-item">
                    <span>{text("Subtotal", "المجموع الفرعي")}</span>
                    <span dir="ltr">{formatMinor(subtotalMinor, lang)}</span>
                  </p>
                  <p className="kitchen-item">
                    <span>
                      {text("Coupon", "قسيمة")}{" "}
                      <span dir="ltr">{coupon.code}</span>
                    </span>
                    <span dir="ltr">
                      {formatMinor(-coupon.discountMinor, lang)}
                    </span>
                  </p>
                </>
              )}
              <p className="kitchen-total">
                <span>{text("Total", "الإجمالي")}</span>
                <strong dir="ltr">{formatMinor(data.totalMinor, lang)}</strong>
              </p>
              {data.owedBackMinor > 0 && (
                <p className="kitchen-item">
                  <span>{text("Owed back", "المبلغ المسترد")}</span>
                  <span dir="ltr">{formatMinor(data.owedBackMinor, lang)}</span>
                </p>
              )}
              {data.adjustments.some((row) => !row.settledAt) && (
                <ul className="staff-adjustments">
                  {data.adjustments
                    .filter((row) => !row.settledAt)
                    .map((row) => (
                      <li key={row.id}>
                        <span dir="ltr">
                          {formatMinor(row.amountMinor, lang)}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void settleCashBack(row.id)}
                        >
                          {text("Cash returned", "تم إرجاع النقد")}
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </section>
            <section className="ops-detail-secondary">
              {!data.voidedAt && (
                <details className="order-edit-fold">
                  <summary>{text("Edit order", "تعديل الطلب")}</summary>
                  <OrderEditPanel
                    id={id}
                    data={data}
                    role={role}
                    menu={menu}
                    onSaved={async () => {
                      await load();
                      onChange();
                    }}
                    onReprint={() =>
                      void printNow(data.printCount > 0 ? "reprint" : "manual")
                    }
                  />
                </details>
              )}
              {pinForDiscount && (
                <SupervisorPinPrompt
                  branchId={data.branchId}
                  action="discount"
                  orderId={id}
                  title={text(
                    "Supervisor approval for discount",
                    "موافقة المشرف على الخصم",
                  )}
                  onApproved={({ token }) => {
                    setPinForDiscount(false);
                    void applyDiscount(token);
                  }}
                  onClose={() => setPinForDiscount(false)}
                />
              )}
              {role === "admin" &&
                !data.voidedAt &&
                data.paidAt &&
                isCounterPaymentMethod(data.paymentMethod) &&
                data.totalMinor > 0 && (
                  <details className="order-edit-fold">
                    <summary>
                      {text("Correct payment method", "تصحيح طريقة الدفع")}
                    </summary>
                    <div
                      className="staff-tender-panel"
                      role="group"
                      aria-label={text(
                        "Correct payment method",
                        "تصحيح طريقة الدفع",
                      )}
                    >
                      <div className="staff-tender-due">
                        <span>{text("Currently", "الحالي")}</span>
                        <strong dir="ltr">
                          {data.tenders.map(tenderLabel).join(" · ") ||
                            text("Cash", "نقد")}
                        </strong>
                      </div>
                      <TenderModePicker
                        ariaLabel={text(
                          "New payment method",
                          "طريقة الدفع الجديدة",
                        )}
                        mode={correctMode}
                        busy={busy}
                        onSelect={(nextMode) => {
                          setCorrectMode(nextMode);
                          if (nextMode === "split") {
                            correctSplit.setPortionMajor("");
                            correctSplit.seed(data?.tenders ?? []);
                          }
                          if (nextMode === "card" && !correctCardLast4) {
                            setCorrectCardLast4(currentCardLast4());
                          }
                        }}
                        text={text}
                      />
                      {correctMode === "split" && (
                        <SplitPortionField
                          totalMinor={data.totalMinor}
                          {...correctSplit.field}
                          busy={busy}
                          idPrefix="staff-correct-split"
                          text={text}
                          lang={lang}
                        />
                      )}
                      {correctMode === "card" && (
                        <CardLast4Field
                          label={text(
                            "Last 4 digits of the card",
                            "آخر ٤ أرقام من البطاقة",
                          )}
                          value={correctCardLast4}
                          disabled={busy}
                          onChange={setCorrectCardLast4}
                        />
                      )}
                      <label className="staff-tender-reason">
                        {text("Reason", "السبب")}
                        <input
                          value={correctReason}
                          maxLength={200}
                          disabled={busy}
                          placeholder={text(
                            "Why is this being corrected?",
                            "لماذا يتم هذا التصحيح؟",
                          )}
                          onChange={(e) => setCorrectReason(e.target.value)}
                        />
                      </label>
                      <div className="staff-tender-modes">
                        <button
                          type="button"
                          className="staff-tender-pay"
                          disabled={busy || !canConfirmCorrection}
                          onClick={() => void correctPayment()}
                        >
                          {text("Save correction", "حفظ التصحيح")}
                        </button>
                      </div>
                    </div>
                  </details>
                )}
              {cancel && (
                <form
                  className="admin-confirm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (role === "admin") void change("cancelled");
                    else setPinForCancel(true);
                  }}
                >
                  <label>
                    {text("Cancellation reason", "سبب الإلغاء")}
                    <select
                      value={reason}
                      onChange={(e) =>
                        setReason(e.target.value as typeof reason)
                      }
                    >
                      {cancellationReasons.map((r) => (
                        <option key={r} value={r}>
                          {reasons[r]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="admin-actions">
                    <button className="danger" disabled={busy} type="submit">
                      {text("Confirm cancellation", "تأكيد الإلغاء")}
                    </button>
                    <button type="button" onClick={() => setCancel(false)}>
                      {t.close}
                    </button>
                  </div>
                </form>
              )}
              {pinForCancel && (
                <SupervisorPinPrompt
                  branchId={data.branchId}
                  action="cancel"
                  orderId={id}
                  title={text(
                    "Supervisor approval to cancel",
                    "موافقة المشرف على الإلغاء",
                  )}
                  onApproved={({ token }) => {
                    setPinForCancel(false);
                    void change("cancelled", { approvalToken: token });
                  }}
                  onClose={() => setPinForCancel(false)}
                />
              )}
              {refunding && (
                <form
                  className="admin-confirm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (refundReason === "other" && !refundNote.trim()) {
                      setError("UPDATE_FAILED");
                      return;
                    }
                    if (voidNeedsRefundAttestation(data) && !refundHandled) {
                      setError("REFUND_REQUIRED");
                      return;
                    }
                    const extra = {
                      reason: refundReason,
                      note: refundNote.trim() || undefined,
                      refundHandled: voidNeedsRefundAttestation(data)
                        ? true
                        : undefined,
                    };
                    if (role === "admin")
                      void change("refunded", extra).then((ok) => {
                        if (ok) {
                          setRefunding(false);
                          setRefundNote("");
                          setRefundHandled(false);
                        }
                      });
                    else setPinForRefund(true);
                  }}
                >
                  <label>
                    {text("Refund reason", "سبب الاسترداد")}
                    <select
                      value={refundReason}
                      onChange={(e) =>
                        setRefundReason(e.target.value as typeof refundReason)
                      }
                    >
                      {voidReasonCodes.map((r) => (
                        <option key={r} value={r}>
                          {voidReasons[r]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="staff-tender-reason">
                    {text("Note", "ملاحظة")}
                    <input
                      value={refundNote}
                      maxLength={200}
                      disabled={busy}
                      placeholder={text(
                        "Why is this payment being refunded?",
                        "لماذا يتم استرداد هذا الدفع؟",
                      )}
                      onChange={(e) => setRefundNote(e.target.value)}
                    />
                  </label>
                  {voidNeedsRefundAttestation(data) && (
                    <label className="staff-tender-reason">
                      <input
                        type="checkbox"
                        checked={refundHandled}
                        disabled={busy}
                        onChange={(e) => setRefundHandled(e.target.checked)}
                      />{" "}
                      {text("Sadad refund handled", "تم استرداد دفعة سداد")}
                    </label>
                  )}
                  <div className="admin-actions">
                    <button
                      className="danger"
                      disabled={
                        busy ||
                        (refundReason === "other" && !refundNote.trim()) ||
                        (voidNeedsRefundAttestation(data) && !refundHandled)
                      }
                      type="submit"
                    >
                      {text("Confirm refund", "تأكيد الاسترداد")}
                    </button>
                    <button type="button" onClick={() => setRefunding(false)}>
                      {t.close}
                    </button>
                  </div>
                </form>
              )}
              {pinForRefund && (
                <SupervisorPinPrompt
                  branchId={data.branchId}
                  action="refund"
                  orderId={id}
                  title={text(
                    "Supervisor approval to refund",
                    "موافقة المشرف على الاسترداد",
                  )}
                  onApproved={({ token }) => {
                    setPinForRefund(false);
                    void change("refunded", {
                      reason: refundReason,
                      note: refundNote.trim() || undefined,
                      refundHandled: voidNeedsRefundAttestation(data)
                        ? true
                        : undefined,
                      approvalToken: token,
                    }).then((ok) => {
                      if (ok) {
                        setRefunding(false);
                        setRefundNote("");
                        setRefundHandled(false);
                      }
                    });
                  }}
                  onClose={() => setPinForRefund(false)}
                />
              )}
              {voiding && (
                <form
                  className="admin-confirm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (role !== "admin" && data.status === "completed")
                      setPinForVoid(true);
                    else void voidInvoice();
                  }}
                >
                  <label>
                    {text("Void reason", "سبب الإلغاء")}
                    <select
                      value={voidReason}
                      onChange={(e) =>
                        setVoidReason(e.target.value as typeof voidReason)
                      }
                    >
                      {voidReasonCodes.map((r) => (
                        <option key={r} value={r}>
                          {voidReasons[r]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="staff-tender-reason">
                    {text("Note", "ملاحظة")}
                    <input
                      value={voidNote}
                      maxLength={200}
                      disabled={busy}
                      placeholder={text(
                        "Why is this invoice being voided?",
                        "لماذا يتم إلغاء هذه الفاتورة؟",
                      )}
                      onChange={(e) => setVoidNote(e.target.value)}
                    />
                  </label>
                  {voidNeedsRefundAttestation(data) && (
                    <label className="staff-tender-reason">
                      <input
                        type="checkbox"
                        checked={voidRefundHandled}
                        disabled={busy}
                        onChange={(e) => setVoidRefundHandled(e.target.checked)}
                      />{" "}
                      {text("Sadad refund handled", "تم استرداد دفعة سداد")}
                    </label>
                  )}
                  <div className="admin-actions">
                    <button
                      className="danger"
                      disabled={
                        busy ||
                        (voidReason === "other" && !voidNote.trim()) ||
                        (voidNeedsRefundAttestation(data) && !voidRefundHandled)
                      }
                      type="submit"
                    >
                      {text("Confirm void", "تأكيد الإلغاء")}
                    </button>
                    <button type="button" onClick={() => setVoiding(false)}>
                      {t.close}
                    </button>
                  </div>
                </form>
              )}
              {pinForVoid && (
                <SupervisorPinPrompt
                  branchId={data.branchId}
                  action="void_completed"
                  orderId={id}
                  title={text(
                    "Supervisor approval to void",
                    "موافقة المشرف على إلغاء الفاتورة",
                  )}
                  onApproved={({ token }) => {
                    setPinForVoid(false);
                    void voidInvoice(token);
                  }}
                  onClose={() => setPinForVoid(false)}
                />
              )}
              <details className="staff-history">
                <summary>{text("Order history", "سجل الطلب")}</summary>
                <ol>
                  {data.history.map((h, i) => (
                    <li key={i}>
                      <time>{formatQatarDateTime(h.at)}</time> ·{" "}
                      {staffLabels[staffStatus(h.to)][lang]}
                      {h.reason &&
                        ` · ${reasons[h.reason as keyof typeof reasons] || h.reason}`}
                    </li>
                  ))}
                </ol>
              </details>
            </section>
          </article>
        </>
      )}
    </section>
  );
}
