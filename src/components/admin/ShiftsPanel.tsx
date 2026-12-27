"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { configuredBranches, type BranchId } from "@/branches/branches";
import { useMenu } from "@/cms/context";
import type { Role } from "@/cms/permissions";
import { useLocale } from "@/i18n/locale";
import { formatQatarDateTime } from "@/lib/datetime";
import { formatMinor } from "@/lib/money";
import {
  denominationTotalMinor,
  exceedsVarianceAlert,
  parseShiftMoneyMinor,
} from "@/ordering/shift-math";
import { formatOrderNumber } from "@/ordering/order-number";
import {
  staffLabels,
  staffStatus,
  statuses,
  type OrderStatus,
} from "@/ordering/status";
import type { ShiftCashMovementLine } from "@/ordering/shift-math";
import type {
  BusinessDayClose,
  OpenOrdersResult,
  ShiftRecord,
  ShiftState,
  TodayShiftRow,
  XReport,
} from "@/ordering/shifts";
import { CashierOutReport } from "@/components/order/CashierOutReport";
import { DayClosingReport } from "@/components/order/DayClosingReport";
import {
  DenominationCounter,
  breakdownFromQuantities,
  quantitiesFromBreakdown,
  type CountMode,
} from "./DenominationCounter";
import { useNotify } from "./Notices";
import { printThermalHtml } from "./print-ticket";
import { SupervisorPinPrompt } from "./SupervisorPinPrompt";

type ShiftApiResponse = ShiftState & {
  history?: ShiftRecord[];
  todayShifts?: TodayShiftRow[];
  dayHistory?: BusinessDayClose[];
};

function orderStatusLabel(status: string, lang: "en" | "ar"): string {
  if ((statuses as readonly string[]).includes(status)) {
    return staffLabels[staffStatus(status as OrderStatus)][lang];
  }
  return status;
}

function formatMajorInput(minor: number | null): string {
  if (minor == null) return "0.00";
  return (minor / 100).toFixed(2);
}

function ShiftReceiptStage({
  shift,
  logo,
  branches,
  closeLabel,
  onClose,
  onPrintError,
  text,
}: {
  shift: ShiftRecord;
  logo?: string;
  branches: Parameters<typeof configuredBranches>[0];
  closeLabel: string;
  onClose: () => void;
  onPrintError: () => void;
  text: (en: string, ar: string) => string;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);

  async function handlePrint() {
    const sheet = paperRef.current?.querySelector(".ticket-sheet");
    if (!sheet || printing) return;
    setPrinting(true);
    try {
      await printThermalHtml(sheet.outerHTML, "Cashier-out report");
    } catch {
      onPrintError();
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="ops-panel ops-shift-receipt-stage">
      <div className="ops-shift-receipt-head">
        <h2>{text("Cashier-out report", "تقرير إخراج الصندوق")}</h2>
        <div className="ops-shift-actions">
          <button
            type="button"
            className="primary"
            disabled={printing}
            onClick={() => void handlePrint()}
          >
            {text("Print receipt", "طباعة الإيصال")}
          </button>
          <button type="button" onClick={onClose}>
            {closeLabel}
          </button>
        </div>
      </div>
      <div className="ops-shift-receipt-paper" ref={paperRef}>
        <CashierOutReport
          shift={shift}
          logo={logo}
          branches={branches}
          embedded
        />
      </div>
    </div>
  );
}

function XReportRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="ops-x-report-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function XReportStage({
  report,
  logo,
  branches,
  lang,
  closeLabel,
  onClose,
  onPrintError,
  text,
}: {
  report: XReport;
  logo?: string;
  branches: Parameters<typeof configuredBranches>[0];
  lang: "en" | "ar";
  closeLabel: string;
  onClose: () => void;
  onPrintError: () => void;
  text: (en: string, ar: string) => string;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);
  const banner = "Today So Far";
  const money = (minor: number) => formatMinor(minor, lang);
  const branchMatch = configuredBranches(branches).find(
    (branch) => branch.slug === report.branchId,
  );
  const branchName = branchMatch
    ? lang === "ar"
      ? branchMatch.nameAr
      : branchMatch.name
    : report.branchId;
  const summary = report.daySummary;
  const live = report.liveShift;
  const liveSummary = live?.summary ?? null;
  const previewDay: BusinessDayClose = {
    id: "BD-00000000-0000-0000-0000-000000000000",
    branchId: report.branchId,
    businessDate: report.businessDate,
    closedAt: report.generatedAt,
    closedBy: live?.openedBy ?? report.closedShifts.at(-1)?.closedBy ?? "",
    summary,
  };

  async function handlePrint() {
    const sheets = paperRef.current?.querySelectorAll(".ticket-sheet");
    if (!sheets?.length || printing) return;
    setPrinting(true);
    try {
      await printThermalHtml(
        [...sheets].map((sheet) => sheet.outerHTML).join(""),
        "Today so far",
      );
    } catch {
      onPrintError();
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="ops-panel ops-shift-receipt-stage ops-x-report-stage">
      <div className="ops-shift-receipt-head">
        <h2>{text("Today so far", "ملخص اليوم حتى الآن")}</h2>
        <div className="ops-shift-actions">
          <button
            type="button"
            className="primary"
            disabled={printing}
            onClick={() => void handlePrint()}
          >
            {text("Print", "طباعة")}
          </button>
          <button type="button" onClick={onClose}>
            {closeLabel}
          </button>
        </div>
      </div>
      <article className="ops-x-report">
        <p className="ops-x-report-kicker">
          {text(
            "This does not close the shift or the business day.",
            "هذا لا يغلق الوردية ولا يوم العمل.",
          )}
        </p>
        <p className="ops-x-report-meta">
          <span>{branchName}</span>
          <span>{formatQatarDateTime(report.generatedAt)}</span>
        </p>

        <section className="ops-x-report-block">
          <h3>{text("Day totals", "إجمالي اليوم")}</h3>
          <XReportRow
            label={text("Orders", "الطلبات")}
            value={String(summary.orderCount)}
          />
          <XReportRow
            label={text("Cash sales", "مبيعات النقد")}
            value={money(summary.cashMinor)}
          />
          <XReportRow
            label={text("Card sales", "مبيعات البطاقة")}
            value={money(summary.cardMinor)}
          />
          <XReportRow
            label={text("Sadad POS", "سداد نقطة البيع")}
            value={money(summary.sadadPosMinor)}
          />
          <XReportRow
            label={text("Website (Sadad)", "الموقع (سداد)")}
            value={money(summary.sadadMinor)}
          />
          {summary.payAtPickupMinor > 0 && (
            <XReportRow
              label={text("Pay at pickup", "الدفع عند الاستلام")}
              value={money(summary.payAtPickupMinor)}
            />
          )}
          <XReportRow
            label={text(
              `Refunds (${summary.refundCount})`,
              `المبالغ المستردة (${summary.refundCount})`,
            )}
            value={money(summary.refundMinor)}
          />
          <XReportRow
            label={text("Pay in", "إيداع")}
            value={money(summary.payInMinor)}
          />
          <XReportRow
            label={text("Pay out", "صرف")}
            value={money(summary.payOutMinor)}
          />
          <XReportRow
            label={text("Safe drop", "إيداع الخزنة")}
            value={money(summary.safeDropMinor)}
          />
          <div className="ops-x-report-row is-total">
            <span>{text("Total sales", "إجمالي المبيعات")}</span>
            <strong>{money(summary.totalSalesMinor)}</strong>
          </div>
        </section>

        {report.priorOpenShift && (
          <section className="ops-x-report-block" role="alert">
            <h3>
              {text(
                "Prior business day shift still open",
                "وردية من يوم عمل سابق ما زالت مفتوحة",
              )}
            </h3>
            <p className="staff-error">
              {text(
                `Opened by ${report.priorOpenShift.openedBy} on ${report.priorOpenShift.businessDate} (${formatQatarDateTime(report.priorOpenShift.openedAt)}). Close it before closing today's business day. Its sales are not included in today's totals.`,
                `فُتحت بواسطة ${report.priorOpenShift.openedBy} في ${report.priorOpenShift.businessDate} (${formatQatarDateTime(report.priorOpenShift.openedAt)}). أغلقها قبل إغلاق يوم العمل الحالي. مبيعاتها غير مدرجة في إجمالي اليوم.`,
              )}
            </p>
          </section>
        )}

        {live && liveSummary && (
          <section className="ops-x-report-block">
            <h3>{text("Open shift", "الوردية المفتوحة")}</h3>
            <p className="ops-shift-meta-row">
              <span>{live.openedBy}</span>
              <span>
                {text("Opened", "فُتحت")} {formatQatarDateTime(live.openedAt)}
              </span>
            </p>
            <XReportRow
              label={text("Opening float", "الرصيد الافتتاحي")}
              value={money(liveSummary.openingFloatMinor)}
            />
            <XReportRow
              label={text("Cash sales", "مبيعات النقد")}
              value={money(liveSummary.cashMinor)}
            />
            <XReportRow
              label={text("Expected cash", "النقد المتوقع")}
              value={money(liveSummary.expectedCashMinor)}
            />
            <XReportRow
              label={text("Card sales", "مبيعات البطاقة")}
              value={money(liveSummary.cardMinor)}
            />
            <XReportRow
              label={text("Orders", "الطلبات")}
              value={String(liveSummary.orderCount)}
            />
            <div className="ops-x-report-row is-total">
              <span>{text("Shift sales", "مبيعات الوردية")}</span>
              <strong>{money(liveSummary.totalSalesMinor)}</strong>
            </div>
          </section>
        )}

        <section className="ops-x-report-block">
          <h3>{text("Closed shifts", "الورديات المغلقة")}</h3>
          {report.closedShifts.length === 0 ? (
            <p className="ops-inline-message">
              {text(
                "No shifts closed yet today.",
                "لا توجد ورديات مغلقة اليوم بعد.",
              )}
            </p>
          ) : (
            <div className="ops-shift-table-wrap">
              <table className="ops-shift-table">
                <thead>
                  <tr>
                    <th>{text("Cashier", "الكاشير")}</th>
                    <th>{text("Closed", "أُغلقت")}</th>
                    <th>{text("Cash", "نقد")}</th>
                    <th>{text("Card", "بطاقة")}</th>
                    <th>{text("Over/short", "زيادة/نقص")}</th>
                    <th>{text("Sales", "المبيعات")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.closedShifts.map((shift) => (
                    <tr key={shift.id}>
                      <td>{shift.closedBy ?? shift.openedBy}</td>
                      <td>
                        {shift.closedAt
                          ? formatQatarDateTime(shift.closedAt)
                          : "—"}
                      </td>
                      <td>
                        {shift.summary ? money(shift.summary.cashMinor) : "—"}
                      </td>
                      <td>
                        {shift.summary ? money(shift.summary.cardMinor) : "—"}
                      </td>
                      <td>
                        {shift.summary?.overShortMinor != null
                          ? money(shift.summary.overShortMinor)
                          : "—"}
                      </td>
                      <td>
                        {shift.summary
                          ? money(shift.summary.totalSalesMinor)
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </article>
      <div className="ops-x-report-print" ref={paperRef} aria-hidden="true">
        {live?.summary && (
          <CashierOutReport
            shift={live}
            logo={logo}
            branches={branches}
            embedded
            banner={banner}
          />
        )}
        <DayClosingReport
          day={previewDay}
          logo={logo}
          branches={branches}
          embedded
          banner={banner}
          midShift
        />
      </div>
    </div>
  );
}

function DayReceiptStage({
  day,
  logo,
  branches,
  closeLabel,
  onClose,
  onPrintError,
  text,
}: {
  day: BusinessDayClose;
  logo?: string;
  branches: Parameters<typeof configuredBranches>[0];
  closeLabel: string;
  onClose: () => void;
  onPrintError: () => void;
  text: (en: string, ar: string) => string;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);

  async function handlePrint() {
    const sheet = paperRef.current?.querySelector(".ticket-sheet");
    if (!sheet || printing) return;
    setPrinting(true);
    try {
      await printThermalHtml(sheet.outerHTML, "Final day closing report");
    } catch {
      onPrintError();
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="ops-panel ops-shift-receipt-stage">
      <div className="ops-shift-receipt-head">
        <h2>{text("Final day closing report", "تقرير إغلاق اليوم النهائي")}</h2>
        <div className="ops-shift-actions">
          <button
            type="button"
            className="primary"
            disabled={printing}
            onClick={() => void handlePrint()}
          >
            {text("Print receipt", "طباعة الإيصال")}
          </button>
          <button type="button" onClick={onClose}>
            {closeLabel}
          </button>
        </div>
      </div>
      <div className="ops-shift-receipt-paper" ref={paperRef}>
        <DayClosingReport day={day} logo={logo} branches={branches} embedded />
      </div>
    </div>
  );
}

export function ShiftsPanel({
  role,
  branchId,
}: {
  role: Role;
  branchId?: string;
}) {
  const menu = useMenu();
  const branches = configuredBranches(menu.branches);
  const logo = menu.settings.documentLogo || menu.settings.logo;
  const { lang } = useLocale();
  const ar = lang === "ar";
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const notify = useNotify();

  const [data, setData] = useState<ShiftApiResponse | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [floatInput, setFloatInput] = useState("0.00");
  const [countedInput, setCountedInput] = useState("");
  const [floatMode, setFloatMode] = useState<CountMode>("denominations");
  const [countedMode, setCountedMode] = useState<CountMode>("denominations");
  const [floatQty, setFloatQty] = useState<Record<string, string>>(() =>
    quantitiesFromBreakdown(null),
  );
  const [countedQty, setCountedQty] = useState<Record<string, string>>(() =>
    quantitiesFromBreakdown(null),
  );
  const [cardInput, setCardInput] = useState("");
  const [closeNote, setCloseNote] = useState("");
  const [justClosed, setJustClosed] = useState<ShiftRecord | null>(null);
  const [justClosedDay, setJustClosedDay] = useState<BusinessDayClose | null>(
    null,
  );
  const [selectedHistory, setSelectedHistory] = useState<ShiftRecord | null>(
    null,
  );
  const [confirmCloseDay, setConfirmCloseDay] = useState(false);
  const [movements, setMovements] = useState<ShiftCashMovementLine[]>([]);
  const [movementKind, setMovementKind] = useState<
    "pay_in" | "pay_out" | "safe_drop"
  >("pay_in");
  const [movementAmount, setMovementAmount] = useState("");
  const [movementReason, setMovementReason] = useState("");
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [pendingApproval, setPendingApproval] = useState<
    | {
        kind: "record";
        payload: {
          kind: "pay_in" | "pay_out" | "safe_drop";
          amountMinor: number;
          reason: string;
        };
      }
    | { kind: "void"; movementId: string; reason: string }
    | null
  >(null);
  const [openOrders, setOpenOrders] = useState<OpenOrdersResult | null>(null);
  const [showOpenOrders, setShowOpenOrders] = useState(false);
  const [confirmOpenOrders, setConfirmOpenOrders] = useState(false);
  const [xReport, setXReport] = useState<XReport | null>(null);
  const [selectedDay, setSelectedDay] = useState<BusinessDayClose | null>(null);

  const resolvedBranch = (
    branchId && branches.some((b) => b.slug === branchId)
      ? branchId
      : branches[0].slug
  ) as BranchId;
  const activeBranch =
    role === "branch_staff" && branchId
      ? (branchId as BranchId)
      : resolvedBranch;

  async function fetchBranch(branch: BranchId, signal?: AbortSignal) {
    const res = await fetch(
      `/api/admin/shifts?branch=${encodeURIComponent(branch)}`,
      {
        cache: "no-store",
        signal,
      },
    );
    const body = (await res.json().catch(() => ({}))) as ShiftApiResponse & {
      code?: string;
    };
    if (!res.ok) throw new Error(body.code || "LOAD_FAILED");
    return body;
  }

  async function fetchOpenOrders(branch: BranchId, signal?: AbortSignal) {
    const res = await fetch(
      `/api/admin/shifts/open-orders?branch=${encodeURIComponent(branch)}`,
      {
        cache: "no-store",
        signal,
      },
    );
    const body = (await res.json().catch(() => ({}))) as OpenOrdersResult & {
      code?: string;
    };
    if (!res.ok) throw new Error(body.code || "LOAD_FAILED");
    return body;
  }

  async function fetchMovements(
    shiftId: string | undefined,
    signal?: AbortSignal,
  ) {
    if (!shiftId) return [] as ShiftCashMovementLine[];
    const res = await fetch(`/api/admin/shifts/${shiftId}/cash-movements`, {
      cache: "no-store",
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as {
      movements?: ShiftCashMovementLine[];
      code?: string;
    };
    if (!res.ok) throw new Error(body.code || "LOAD_FAILED");
    return body.movements ?? [];
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchBranch(activeBranch, controller.signal)
      .then(async (body) => {
        const nextMovements = await fetchMovements(
          body.openShift?.id,
          controller.signal,
        );
        const nextOpenOrders = await fetchOpenOrders(
          activeBranch,
          controller.signal,
        );
        setData(body);
        setMovements(nextMovements);
        setOpenOrders(nextOpenOrders);
        setFloatInput(formatMajorInput(body.previousClosingCashMinor));
        setFloatQty(quantitiesFromBreakdown(null));
        setFloatMode("denominations");
        setError("");
      })
      .catch((err) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setError("LOAD_FAILED");
      });
    return () => controller.abort();
  }, [activeBranch]);

  async function handleOpenShift(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const floatBreakdown =
      floatMode === "denominations" ? breakdownFromQuantities(floatQty) : null;
    const minor =
      floatMode === "denominations"
        ? floatBreakdown
          ? denominationTotalMinor(floatBreakdown)
          : null
        : parseShiftMoneyMinor(floatInput);
    if (minor == null) {
      setError("INVALID_FLOAT");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/shifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId: activeBranch,
          openingFloatMinor: minor,
          ...(floatBreakdown
            ? { openingFloatDenominations: floatBreakdown }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) throw new Error(body.code || "OPEN_FAILED");
      notify({ tone: "ok", text: text("Shift opened", "تم فتح الوردية") });
      setJustClosed(null);
      setJustClosedDay(null);
      setCountedInput("");
      setCountedQty(quantitiesFromBreakdown(null));
      setCountedMode("denominations");
      setCardInput("");
      setCloseNote("");
      const refreshed = await fetchBranch(activeBranch);
      setData(refreshed);
      setMovements(await fetchMovements(refreshed.openShift?.id));
      setOpenOrders(await fetchOpenOrders(activeBranch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "OPEN_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(event: FormEvent) {
    event.preventDefault();
    if (busy || !data?.openShift) return;
    const countedBreakdown =
      countedMode === "denominations"
        ? breakdownFromQuantities(countedQty)
        : null;
    const minor =
      countedMode === "denominations"
        ? countedBreakdown
          ? denominationTotalMinor(countedBreakdown)
          : null
        : parseShiftMoneyMinor(countedInput);
    if (minor == null) {
      setError("INVALID_COUNTED");
      return;
    }
    const cardMinor = cardInput.trim() ? parseShiftMoneyMinor(cardInput) : null;
    if (cardInput.trim() && cardMinor == null) {
      setError("INVALID_CARD");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/shifts/${data.openShift.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          countedCashMinor: minor,
          ...(countedBreakdown
            ? { countedDenominations: countedBreakdown }
            : {}),
          ...(cardMinor != null ? { countedCardMinor: cardMinor } : {}),
          ...(closeNote.trim() ? { note: closeNote.trim() } : {}),
        }),
      });
      const closed = (await res.json().catch(() => ({}))) as ShiftRecord & {
        code?: string;
      };
      if (!res.ok) throw new Error(closed.code || "CLOSE_FAILED");
      notify({ tone: "ok", text: text("Shift closed", "تم إغلاق الوردية") });
      setJustClosed(closed);
      setJustClosedDay(null);
      setCountedInput("");
      setCountedQty(quantitiesFromBreakdown(null));
      setCountedMode("denominations");
      setCardInput("");
      setCloseNote("");
      const refreshed = await fetchBranch(activeBranch);
      setData(refreshed);
      setMovements(await fetchMovements(refreshed.openShift?.id));
      setOpenOrders(await fetchOpenOrders(activeBranch));
      setFloatInput(formatMajorInput(refreshed.previousClosingCashMinor));
      setFloatQty(quantitiesFromBreakdown(null));
      setFloatMode("denominations");
    } catch (err) {
      setError(err instanceof Error ? err.message : "CLOSE_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function submitRecordMovement(
    payload: {
      kind: "pay_in" | "pay_out" | "safe_drop";
      amountMinor: number;
      reason: string;
    },
    approvalToken?: string,
  ) {
    if (busy || !data?.openShift) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/shifts/${data.openShift.id}/cash-movements`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(approvalToken
              ? { "x-supervisor-approval": approvalToken }
              : {}),
          },
          body: JSON.stringify(payload),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) throw new Error(body.code || "MOVEMENT_FAILED");
      setMovementAmount("");
      setMovementReason("");
      const listed = await fetch(
        `/api/admin/shifts/${data.openShift.id}/cash-movements`,
        { cache: "no-store" },
      );
      const listedBody = (await listed.json().catch(() => ({}))) as {
        movements?: ShiftCashMovementLine[];
      };
      setMovements(listedBody.movements ?? []);
      notify({
        tone: "ok",
        text: text("Cash movement recorded", "تم تسجيل حركة النقد"),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "MOVEMENT_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordMovement(event: FormEvent) {
    event.preventDefault();
    if (busy || !data?.openShift) return;
    const amountMinor = parseShiftMoneyMinor(movementAmount);
    if (amountMinor == null || amountMinor <= 0) {
      setError("INVALID_MOVEMENT");
      return;
    }
    const reason = movementReason.trim();
    if (!reason) {
      setError("INVALID_MOVEMENT");
      return;
    }
    const payload = { kind: movementKind, amountMinor, reason };
    if (role === "branch_staff" && movementKind !== "pay_in") {
      setPendingApproval({ kind: "record", payload });
      return;
    }
    await submitRecordMovement(payload);
  }

  async function submitVoidMovement(
    movementId: string,
    reason: string,
    approvalToken?: string,
  ) {
    if (busy || !data?.openShift) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/shifts/${data.openShift.id}/cash-movements/${movementId}/void`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(approvalToken
              ? { "x-supervisor-approval": approvalToken }
              : {}),
          },
          body: JSON.stringify({ reason }),
        },
      );
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) throw new Error(body.code || "MOVEMENT_FAILED");
      setVoidingId(null);
      setVoidReason("");
      const listed = await fetch(
        `/api/admin/shifts/${data.openShift.id}/cash-movements`,
        { cache: "no-store" },
      );
      const listedBody = (await listed.json().catch(() => ({}))) as {
        movements?: ShiftCashMovementLine[];
      };
      setMovements(listedBody.movements ?? []);
      notify({
        tone: "ok",
        text: text("Cash movement voided", "تم إلغاء حركة النقد"),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "MOVEMENT_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmVoidMovement(movementId: string) {
    if (busy || !data?.openShift) return;
    const reason = voidReason.trim();
    if (!reason) {
      setError("VOID_REASON_REQUIRED");
      return;
    }
    if (role === "branch_staff") {
      setPendingApproval({ kind: "void", movementId, reason });
      return;
    }
    await submitVoidMovement(movementId, reason);
  }

  async function handleXReport() {
    if (busy || role !== "admin") return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/shifts/x-report?branch=${encodeURIComponent(activeBranch)}`,
        { cache: "no-store" },
      );
      const body = (await res.json().catch(() => ({}))) as XReport & {
        code?: string;
      };
      if (!res.ok) throw new Error(body.code || "LOAD_FAILED");
      setXReport(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "LOAD_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function beginCloseDayConfirm() {
    if (busy || role !== "admin") return;
    setBusy(true);
    setError("");
    try {
      const next = await fetchOpenOrders(activeBranch);
      setOpenOrders(next);
      setConfirmOpenOrders(false);
      setConfirmCloseDay(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "LOAD_FAILED");
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseDay() {
    if (busy || role !== "admin") return;
    if ((openOrders?.openTotal ?? 0) > 0 && !confirmOpenOrders) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/business-days/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branchId: activeBranch }),
      });
      const closed = (await res
        .json()
        .catch(() => ({}))) as BusinessDayClose & { code?: string };
      if (!res.ok) throw new Error(closed.code || "CLOSE_DAY_FAILED");
      notify({
        tone: "ok",
        text: text("Business day closed", "تم إغلاق يوم العمل"),
      });
      setJustClosedDay(closed);
      setJustClosed(null);
      setConfirmCloseDay(false);
      setConfirmOpenOrders(false);
      const refreshed = await fetchBranch(activeBranch);
      setData(refreshed);
      setMovements(await fetchMovements(refreshed.openShift?.id));
      setOpenOrders(await fetchOpenOrders(activeBranch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "CLOSE_DAY_FAILED");
      setConfirmCloseDay(false);
    } finally {
      setBusy(false);
    }
  }

  const branchLabel = (slug: string) => {
    const match = branches.find((b) => b.slug === slug);
    return match ? (ar ? match.nameAr : match.name) : slug;
  };

  const errorText = (() => {
    if (error === "INVALID_FLOAT")
      return text(
        "Enter a valid opening float amount.",
        "أدخل مبلغ رصيد افتتاحي صحيح.",
      );
    if (error === "INVALID_COUNTED")
      return text(
        "Enter the counted cash amount to close the shift.",
        "أدخل مبلغ النقد المعدود لإغلاق الوردية.",
      );
    if (error === "INVALID_CARD")
      return text(
        "Enter a valid card terminal total, or leave it blank.",
        "أدخل إجمالي جهاز البطاقة بشكل صحيح، أو اتركه فارغاً.",
      );
    if (error === "INVALID_MOVEMENT")
      return text(
        "Enter a cash movement amount and a reason.",
        "أدخل مبلغ حركة النقد والسبب.",
      );
    if (error === "VOID_REASON_REQUIRED")
      return text(
        "Enter a reason to void this cash movement.",
        "أدخل سبباً لإلغاء حركة النقد هذه.",
      );
    if (error === "APPROVAL_REQUIRED")
      return text(
        "Supervisor PIN approval is required for this cash movement.",
        "موافقة رمز المشرف مطلوبة لحركة النقد هذه.",
      );
    if (error === "APPROVAL_INVALID")
      return text(
        "Supervisor approval expired or is invalid. Try again.",
        "انتهت صلاحية موافقة المشرف أو غير صالحة. حاول مجدداً.",
      );
    if (error === "SHIFT_ALREADY_OPEN")
      return text(
        "This branch already has an open shift.",
        "يوجد وردية مفتوحة بالفعل لهذا الفرع.",
      );
    if (
      error === "DAY_ALREADY_CLOSED" ||
      error === "SHIFT_ALREADY_CLOSED_TODAY"
    ) {
      return text(
        "Today's business day is already closed. Open again after 6:00 AM.",
        "تم إغلاق يوم العمل بالفعل. يمكن الفتح مجدداً بعد الساعة ٦:٠٠ صباحاً.",
      );
    }
    if (error === "DAY_HAS_OPEN_SHIFT") {
      return text(
        "Close the open shift before closing the business day.",
        "أغلق الوردية المفتوحة قبل إغلاق يوم العمل.",
      );
    }
    if (error === "DAY_NO_SHIFTS") {
      return text(
        "Close at least one shift before closing the business day.",
        "أغلق وردية واحدة على الأقل قبل إغلاق يوم العمل.",
      );
    }
    if (error === "SHIFT_ALREADY_CLOSED") {
      return text("This shift is already closed.", "هذه الوردية مغلقة بالفعل.");
    }
    if (error === "FORBIDDEN") {
      return text(
        "Only an authorized admin can close the business day.",
        "فقط المسؤول المصرح يمكنه إغلاق يوم العمل.",
      );
    }
    if (error === "PRINT_FAILED")
      return text(
        "Unable to print receipt. Please retry.",
        "تعذّرت طباعة الإيصال. يرجى المحاولة مجدداً.",
      );
    return text(
      "Could not update shift. Please retry.",
      "تعذّر تحديث الوردية. يرجى المحاولة مجدداً.",
    );
  })();

  return (
    <section className="ops-shifts" dir={ar ? "rtl" : "ltr"} aria-busy={busy}>
      {error && (
        <p role="alert" className="staff-error">
          {errorText}
        </p>
      )}

      {justClosed && (
        <div className="ops-shift-just-closed">
          <ShiftReceiptStage
            shift={justClosed}
            logo={logo}
            branches={menu.branches}
            closeLabel={text("Done", "تم")}
            onClose={() => setJustClosed(null)}
            onPrintError={() => setError("PRINT_FAILED")}
            text={text}
          />
        </div>
      )}

      {xReport && (
        <div className="ops-shift-just-closed">
          <XReportStage
            report={xReport}
            logo={logo}
            branches={menu.branches}
            lang={lang}
            closeLabel={text("Close", "إغلاق")}
            onClose={() => setXReport(null)}
            onPrintError={() => setError("PRINT_FAILED")}
            text={text}
          />
        </div>
      )}

      {justClosedDay && (
        <div className="ops-shift-just-closed">
          <DayReceiptStage
            day={justClosedDay}
            logo={logo}
            branches={menu.branches}
            closeLabel={text("Done", "تم")}
            onClose={() => setJustClosedDay(null)}
            onPrintError={() => setError("PRINT_FAILED")}
            text={text}
          />
        </div>
      )}

      {!data && !error && (
        <p className="ops-inline-message">
          {text("Loading shift status…", "جارٍ تحميل حالة الوردية…")}
        </p>
      )}

      {data && (
        <section className="ops-shift-tier">
          <div className="ops-shift-head-row">
            <h2>{text("Shift", "الوردية")}</h2>
            <span
              className={`ops-pay-badge ${data.openShift ? "is-cash" : data.dayClosed ? "is-pickup" : "is-split"}`}
            >
              {data.openShift
                ? text("Shift open", "الوردية مفتوحة")
                : data.dayClosed
                  ? text("Day closed", "اليوم مغلق")
                  : text("Ready for shift", "جاهز لفتح وردية")}
            </span>
          </div>
          <p className="ops-shift-meta">
            {text(
              "Closing a shift hands over the drawer. The business day stays open.",
              "إغلاق الوردية يسلّم الدرج. يوم العمل يبقى مفتوحاً.",
            )}
          </p>

          {data && !data.openShift && data.dayClosed && (
            <section className="ops-panel ops-shift-form">
              <div className="ops-shift-head-row">
                <h2>
                  {text(
                    "Today's business day is closed",
                    "تم إغلاق يوم العمل لليوم",
                  )}
                </h2>
                <span className="ops-pay-badge is-pickup">
                  {branchLabel(activeBranch)}
                </span>
              </div>
              <div className="ops-shift-meta-row">
                <span>
                  {text("Business date:", "تاريخ العمل:")}{" "}
                  <strong dir="ltr">{data.dayClosed.businessDate}</strong>
                </span>
                <span>
                  {text("Closed:", "الإغلاق:")}{" "}
                  {formatQatarDateTime(data.dayClosed.closedAt)} (
                  {data.dayClosed.closedBy})
                </span>
              </div>
              <p className="ops-shift-meta">
                {text(
                  "The business day is closed. The next day opens after 6:00 AM. Closing a shift alone does not close the day.",
                  "يوم العمل مغلق. يُفتح اليوم التالي بعد الساعة ٦:٠٠ صباحاً. إغلاق الوردية وحده لا يغلق اليوم.",
                )}
              </p>
              {role === "admin" && (
                <div className="ops-shift-actions">
                  <a
                    className="ops-quiet-button"
                    href={`/cms/business-days/${data.dayClosed.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {text("View day report", "عرض تقرير اليوم")}
                  </a>
                </div>
              )}
            </section>
          )}

          {data && !data.openShift && !data.dayClosed && (
            <form
              className="ops-panel ops-shift-form"
              onSubmit={handleOpenShift}
            >
              <div className="ops-shift-head-row">
                <h2>{text("Open shift", "فتح الوردية")}</h2>
                <span className="ops-pay-badge is-split">
                  {branchLabel(activeBranch)}
                </span>
              </div>
              <p className="ops-shift-meta">
                {data.previousClosingCashMinor != null
                  ? text(
                      `Prefilled from last closing cash (${formatMinor(data.previousClosingCashMinor, lang)}).`,
                      `مُعبّأ من آخر إغلاق نقدي (${formatMinor(data.previousClosingCashMinor, lang)}).`,
                    )
                  : text(
                      "Enter the cash float in the drawer to start the shift.",
                      "أدخل الرصيد النقدي في الدرج لبدء الوردية.",
                    )}
              </p>
              <DenominationCounter
                mode={floatMode}
                quantities={floatQty}
                totalInput={floatInput}
                totalLabel={text(
                  "Opening float (QAR)",
                  "الرصيد الافتتاحي (ر.ق)",
                )}
                disabled={busy}
                lang={lang}
                text={text}
                onModeChange={setFloatMode}
                onQuantitiesChange={setFloatQty}
                onTotalChange={setFloatInput}
              />
              <div className="ops-shift-actions">
                <button type="submit" className="primary" disabled={busy}>
                  {text("Open shift", "فتح الوردية")}
                </button>
              </div>
            </form>
          )}

          {data?.openShift && (
            <form
              className="ops-panel ops-shift-form"
              onSubmit={handleCloseShift}
            >
              <div className="ops-shift-head-row">
                <h2>{text("Close shift", "إغلاق الوردية")}</h2>
                <span className="ops-pay-badge is-cash">
                  {branchLabel(activeBranch)}
                </span>
              </div>
              <div className="ops-shift-meta-row">
                <span>
                  {text("Opened:", "الفتح:")}{" "}
                  {formatQatarDateTime(data.openShift.openedAt)} (
                  {data.openShift.openedBy})
                </span>
                <span>
                  {text("Opening float:", "الرصيد الافتتاحي:")}{" "}
                  <strong dir="ltr">
                    {formatMinor(data.openShift.openingFloatMinor, lang)}
                  </strong>
                </span>
              </div>

              <DenominationCounter
                mode={countedMode}
                quantities={countedQty}
                totalInput={countedInput}
                totalLabel={text(
                  "Counted cash in drawer (QAR)",
                  "النقد المعدود في الدرج (ر.ق)",
                )}
                disabled={busy}
                lang={lang}
                text={text}
                onModeChange={setCountedMode}
                onQuantitiesChange={setCountedQty}
                onTotalChange={setCountedInput}
              />
              <label className="staff-tender-reason">
                {text(
                  "Card terminal total (optional)",
                  "إجمالي جهاز البطاقة (اختياري)",
                )}
                <input
                  className="ops-shift-money"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={cardInput}
                  disabled={busy}
                  onChange={(e) => setCardInput(e.target.value)}
                />
              </label>
              <label className="staff-tender-reason">
                {text("Note (optional)", "ملاحظة (اختياري)")}
                <input
                  maxLength={300}
                  value={closeNote}
                  disabled={busy}
                  onChange={(e) => setCloseNote(e.target.value)}
                />
              </label>
              {openOrders && openOrders.openTotal > 0 && (
                <div className="ops-shift-notice">
                  <p>
                    {text(
                      `${openOrders.openTotal} orders still open, ${openOrders.unpaidTotal} unpaid. The next shift can finish them.`,
                      `${openOrders.openTotal} طلبات ما زالت مفتوحة، منها ${openOrders.unpaidTotal} غير مدفوعة. يمكن للوردية التالية إنهاؤها.`,
                    )}
                  </p>
                  <button
                    type="button"
                    className="ops-quiet-button"
                    onClick={() => setShowOpenOrders((value) => !value)}
                  >
                    {showOpenOrders
                      ? text("Hide orders", "إخفاء الطلبات")
                      : text("Show orders", "عرض الطلبات")}
                  </button>
                  {showOpenOrders && (
                    <ul className="ops-open-orders">
                      {openOrders.orders.map((order) => (
                        <li key={order.id}>
                          <span>#{formatOrderNumber(order.orderNumber)}</span>
                          <span>{orderStatusLabel(order.status, lang)}</span>
                          <span>
                            {order.unpaid
                              ? text("Unpaid", "غير مدفوع")
                              : text("Paid", "مدفوع")}
                          </span>
                          <span dir="ltr">
                            {formatMinor(order.totalMinor, lang)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div className="ops-shift-actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={
                    busy || (countedMode === "total" && !countedInput.trim())
                  }
                >
                  {text("Close shift", "إغلاق الوردية")}
                </button>
              </div>
              <p className="ops-shift-meta">
                {text(
                  "Closing a shift does not close the business day. The next cashier can open a new shift on the same day.",
                  "إغلاق الوردية لا يغلق يوم العمل. يمكن للكاشير التالي فتح وردية جديدة في نفس اليوم.",
                )}
              </p>
            </form>
          )}

          {data?.openShift && (
            <section className="ops-panel ops-shift-form">
              <div className="ops-shift-head-row">
                <h2>{text("Cash movements", "حركات النقد")}</h2>
              </div>
              <p className="ops-shift-meta">
                {text(
                  "Record cash added to the drawer, cash paid out, or cash moved to the safe. Void a wrong entry while the shift is open.",
                  "سجّل النقد المضاف إلى الدرج، أو المدفوع، أو المنقول إلى الخزنة. يمكن إلغاء قيد خاطئ ما دامت الوردية مفتوحة.",
                )}
              </p>
              <form className="ops-shift-form" onSubmit={handleRecordMovement}>
                <div className="ops-shift-actions">
                  {(
                    [
                      ["pay_in", text("Pay in", "إيداع")],
                      ["pay_out", text("Pay out", "صرف")],
                      ["safe_drop", text("Safe drop", "إيداع الخزنة")],
                    ] as const
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      className={movementKind === kind ? "primary" : undefined}
                      disabled={busy}
                      onClick={() => setMovementKind(kind)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="ops-shift-meta">
                  {movementKind === "pay_in"
                    ? text(
                        "Pay in: cash added to the drawer",
                        "إيداع: نقد أُضيف إلى الدرج",
                      )
                    : movementKind === "pay_out"
                      ? text(
                          "Pay out: cash paid out of the drawer",
                          "صرف: نقد دُفع من الدرج",
                        )
                      : text(
                          "Safe drop: cash moved from the drawer to the safe",
                          "إيداع الخزنة: نقد نُقل من الدرج إلى الخزنة",
                        )}
                </p>
                <label className="staff-tender-reason">
                  {text("Amount (QAR)", "المبلغ (ر.ق)")}
                  <input
                    className="ops-shift-money"
                    inputMode="decimal"
                    value={movementAmount}
                    disabled={busy}
                    onChange={(e) => setMovementAmount(e.target.value)}
                  />
                </label>
                <label className="staff-tender-reason">
                  {text("Reason", "السبب")}
                  <input
                    maxLength={200}
                    value={movementReason}
                    disabled={busy}
                    onChange={(e) => setMovementReason(e.target.value)}
                  />
                </label>
                <div className="ops-shift-actions">
                  <button
                    type="submit"
                    className="primary"
                    disabled={
                      busy || !movementAmount.trim() || !movementReason.trim()
                    }
                  >
                    {text("Record movement", "تسجيل الحركة")}
                  </button>
                </div>
              </form>
              {movements.length === 0 ? (
                <p className="ops-inline-message">
                  {text(
                    "No cash movements on this shift yet.",
                    "لا توجد حركات نقد لهذه الوردية بعد.",
                  )}
                </p>
              ) : (
                <ul className="ops-cash-movements">
                  {movements.map((movement) => (
                    <li
                      key={movement.id}
                      className={movement.voidedAt ? "is-voided" : undefined}
                    >
                      <span>
                        {movement.kind === "pay_in"
                          ? text("Pay in", "إيداع")
                          : movement.kind === "pay_out"
                            ? text("Pay out", "صرف")
                            : text("Safe drop", "إيداع الخزنة")}
                      </span>
                      <span dir="ltr">
                        {formatMinor(movement.amountMinor, lang)}
                      </span>
                      <span>{movement.reason}</span>
                      <span>{movement.createdBy}</span>
                      <span>{formatQatarDateTime(movement.createdAt)}</span>
                      {!movement.voidedAt &&
                        (voidingId === movement.id ? (
                          <>
                            <input
                              aria-label={text("Void reason", "سبب الإلغاء")}
                              placeholder={text("Void reason", "سبب الإلغاء")}
                              maxLength={200}
                              value={voidReason}
                              disabled={busy}
                              onChange={(e) => setVoidReason(e.target.value)}
                            />
                            <button
                              type="button"
                              className="ops-quiet-button"
                              disabled={busy || !voidReason.trim()}
                              onClick={() =>
                                void handleConfirmVoidMovement(movement.id)
                              }
                            >
                              {text("Confirm void", "تأكيد الإلغاء")}
                            </button>
                            <button
                              type="button"
                              className="ops-quiet-button"
                              disabled={busy}
                              onClick={() => {
                                setVoidingId(null);
                                setVoidReason("");
                                setError("");
                              }}
                            >
                              {text("Cancel", "تراجع")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="ops-quiet-button"
                            disabled={busy}
                            onClick={() => {
                              setVoidingId(movement.id);
                              setVoidReason("");
                              setError("");
                            }}
                          >
                            {text("Void", "إلغاء")}
                          </button>
                        ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </section>
      )}

      {role === "admin" && data && (
        <section className="ops-shift-tier">
          <section className="ops-panel ops-shift-form">
            <div className="ops-shift-head-row">
              <h2>{text("Today so far", "ملخص اليوم حتى الآن")}</h2>
            </div>
            <p className="ops-shift-meta">
              {text(
                "Read-only snapshot of today so far. It does not close the shift or the business day.",
                "لقطة للقراءة فقط لملخص اليوم حتى الآن. لا تغلق الوردية ولا يوم العمل.",
              )}
            </p>
            <div className="ops-shift-actions">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void handleXReport()}
              >
                {text("View live summary", "عرض الملخص المباشر")}
              </button>
            </div>
          </section>

          {data.todayShifts && (
            <section className="ops-panel ops-shift-history">
              <h3>{text("Today's shifts", "ورديات اليوم")}</h3>
              {data.todayShifts.length === 0 ? (
                <p className="ops-inline-message">
                  {text("No shifts yet today.", "لا توجد ورديات اليوم بعد.")}
                </p>
              ) : (
                <div className="ops-shift-table-wrap">
                  <table className="ops-shift-table">
                    <thead>
                      <tr>
                        <th>{text("Cashier", "الكاشير")}</th>
                        <th>{text("Opened", "الفتح")}</th>
                        <th>{text("Closed", "الإغلاق")}</th>
                        <th>{text("Counted cash", "النقد المعدود")}</th>
                        <th>{text("Over / short", "الفرق")}</th>
                        <th>{text("Alert", "التنبيه")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.todayShifts.map((row) => (
                        <tr key={row.id}>
                          <td>{row.closedBy ?? row.openedBy}</td>
                          <td>{formatQatarDateTime(row.openedAt)}</td>
                          <td>
                            {row.closedAt
                              ? formatQatarDateTime(row.closedAt)
                              : text("Open", "مفتوحة")}
                          </td>
                          <td dir="ltr">
                            {row.countedCashMinor != null
                              ? formatMinor(row.countedCashMinor, lang)
                              : "-"}
                          </td>
                          <td dir="ltr">
                            {row.overShortMinor != null
                              ? formatMinor(row.overShortMinor, lang)
                              : "-"}
                          </td>
                          <td>
                            {row.overThreshold ? (
                              <span className="ops-pay-badge is-cash">
                                {text("Over threshold", "فوق الحد")}
                              </span>
                            ) : (
                              "-"
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {!data.dayClosed && (
            <section className="ops-panel ops-shift-form">
              <div className="ops-shift-head-row">
                <h2>{text("End of day", "نهاية اليوم")}</h2>
                <span className="ops-pay-badge is-pickup">
                  {branchLabel(activeBranch)}
                </span>
              </div>
              <p className="ops-shift-meta">
                {text(
                  "Manager final daily close. Locks today's sales and creates the final day closing report.",
                  "الإغلاق اليومي النهائي للمسؤول. يقفل مبيعات اليوم وينشئ تقرير إغلاق اليوم النهائي.",
                )}
              </p>
              {data.openShift ? (
                <p className="ops-shift-meta">
                  {text(
                    "Close the open shift first. End of day stays inactive until the drawer is handed over.",
                    "أغلق الوردية المفتوحة أولاً. تبقى نهاية اليوم غير نشطة حتى تسليم الدرج.",
                  )}
                </p>
              ) : !confirmCloseDay ? (
                <div className="ops-shift-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void beginCloseDayConfirm()}
                  >
                    {text("End of day", "نهاية اليوم")}
                  </button>
                </div>
              ) : (
                <div className="ops-shift-form">
                  {openOrders && openOrders.openTotal > 0 && (
                    <div className="ops-shift-notice">
                      <p>
                        {text(
                          `${openOrders.openTotal} orders are still open, ${openOrders.unpaidTotal} unpaid`,
                          `${openOrders.openTotal} طلبات ما زالت مفتوحة، منها ${openOrders.unpaidTotal} غير مدفوعة`,
                        )}
                      </p>
                      <ul className="ops-open-orders">
                        {openOrders.orders.map((order) => (
                          <li key={order.id}>
                            <span>#{formatOrderNumber(order.orderNumber)}</span>
                            <span>{orderStatusLabel(order.status, lang)}</span>
                            <span>
                              {order.unpaid
                                ? text("Unpaid", "غير مدفوع")
                                : text("Paid", "مدفوع")}
                            </span>
                            <span dir="ltr">
                              {formatMinor(order.totalMinor, lang)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <label className="ops-shift-tick">
                        <input
                          type="checkbox"
                          checked={confirmOpenOrders}
                          disabled={busy}
                          onChange={(e) =>
                            setConfirmOpenOrders(e.target.checked)
                          }
                        />
                        {text(
                          "Close the day with these orders still open",
                          "إغلاق اليوم مع بقاء هذه الطلبات مفتوحة",
                        )}
                      </label>
                    </div>
                  )}
                  <div className="ops-shift-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={
                        busy ||
                        ((openOrders?.openTotal ?? 0) > 0 && !confirmOpenOrders)
                      }
                      onClick={() => void handleCloseDay()}
                    >
                      {text("Confirm end of day", "تأكيد نهاية اليوم")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfirmCloseDay(false);
                        setConfirmOpenOrders(false);
                      }}
                    >
                      {text("Cancel", "إلغاء")}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {data.history && (
            <section className="ops-panel ops-shift-history">
              <h2>{text("Closed shifts", "الورديات المغلقة")}</h2>
              {data.history.length === 0 ? (
                <p className="ops-inline-message">
                  {text(
                    "No closed shifts yet for this branch.",
                    "لا توجد ورديات مغلقة بعد لهذا الفرع.",
                  )}
                </p>
              ) : (
                <div className="ops-shift-table-wrap">
                  <table className="ops-shift-table">
                    <thead>
                      <tr>
                        <th>{text("Opened", "الفتح")}</th>
                        <th>{text("Closed", "الإغلاق")}</th>
                        <th>{text("Orders", "الطلبات")}</th>
                        <th>{text("Cash", "نقد")}</th>
                        <th>{text("Card", "بطاقة")}</th>
                        <th>{text("Sadad POS", "سداد نقطة البيع")}</th>
                        <th>{text("Website (Sadad)", "الموقع (سداد)")}</th>
                        <th>{text("Refunds", "المرتجعات")}</th>
                        <th>{text("Over / Short", "الفرق")}</th>
                        <th>{text("Alert", "التنبيه")}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {data.history.map((row) => (
                        <tr key={row.id}>
                          <td>{formatQatarDateTime(row.openedAt)}</td>
                          <td>
                            {row.closedAt
                              ? formatQatarDateTime(row.closedAt)
                              : "-"}
                          </td>
                          <td dir="ltr">{row.summary?.orderCount ?? 0}</td>
                          <td dir="ltr">
                            {formatMinor(row.summary?.cashMinor ?? 0, lang)}
                          </td>
                          <td dir="ltr">
                            {formatMinor(row.summary?.cardMinor ?? 0, lang)}
                          </td>
                          <td dir="ltr">
                            {formatMinor(row.summary?.sadadPosMinor ?? 0, lang)}
                          </td>
                          <td dir="ltr">
                            {formatMinor(row.summary?.sadadMinor ?? 0, lang)}
                          </td>
                          <td dir="ltr">
                            {formatMinor(row.summary?.refundMinor ?? 0, lang)}
                          </td>
                          <td dir="ltr">
                            {row.summary?.overShortMinor != null
                              ? formatMinor(row.summary.overShortMinor, lang)
                              : "-"}
                          </td>
                          <td>
                            {row.summary &&
                            exceedsVarianceAlert(
                              row.summary.overShortMinor,
                              row.summary.cardOverShortMinor,
                              row.summary.varianceAlertMinor,
                            ) ? (
                              <span className="ops-pay-badge is-cash">
                                {text("Over threshold", "فوق الحد")}
                              </span>
                            ) : (
                              "-"
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="ops-quiet-button"
                              onClick={() => setSelectedHistory(row)}
                            >
                              {text("View", "عرض")}
                            </button>{" "}
                            <a
                              className="ops-quiet-button"
                              href={`/cms/shifts/${row.id}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {text("Print", "طباعة")}
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {selectedHistory && (
                <div className="ops-shift-just-closed">
                  <ShiftReceiptStage
                    shift={selectedHistory}
                    logo={logo}
                    branches={menu.branches}
                    closeLabel={text("Close", "إغلاق")}
                    onClose={() => setSelectedHistory(null)}
                    onPrintError={() => setError("PRINT_FAILED")}
                    text={text}
                  />
                </div>
              )}
            </section>
          )}

          {data.dayHistory && (
            <section className="ops-panel ops-shift-history">
              <h2>{text("Closed business days", "أيام العمل المغلقة")}</h2>
              {data.dayHistory.length === 0 ? (
                <p className="ops-inline-message">
                  {text(
                    "No closed business days yet for this branch.",
                    "لا توجد أيام عمل مغلقة بعد لهذا الفرع.",
                  )}
                </p>
              ) : (
                <div className="ops-shift-table-wrap">
                  <table className="ops-shift-table">
                    <thead>
                      <tr>
                        <th>{text("Business date", "تاريخ العمل")}</th>
                        <th>{text("Closed", "الإغلاق")}</th>
                        <th>{text("Closed by", "أغلقه")}</th>
                        <th>{text("Shifts", "الورديات")}</th>
                        <th>{text("Orders", "الطلبات")}</th>
                        <th>{text("Total sales", "إجمالي المبيعات")}</th>
                        <th>{text("Cash over / short", "فرق النقد")}</th>
                        <th>{text("Card over / short", "فرق البطاقة")}</th>
                        <th>{text("Alert", "التنبيه")}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {data.dayHistory.map((row) => {
                        const cashOverShort = row.summary.shifts.reduce(
                          (sum, shift) => sum + (shift.overShortMinor ?? 0),
                          0,
                        );
                        return (
                          <tr key={row.id}>
                            <td dir="ltr">{row.businessDate}</td>
                            <td>{formatQatarDateTime(row.closedAt)}</td>
                            <td>{row.closedBy}</td>
                            <td dir="ltr">{row.summary.shiftCount}</td>
                            <td dir="ltr">{row.summary.orderCount}</td>
                            <td dir="ltr">
                              {formatMinor(row.summary.totalSalesMinor, lang)}
                            </td>
                            <td dir="ltr">
                              {formatMinor(cashOverShort, lang)}
                            </td>
                            <td dir="ltr">
                              {row.summary.cardOverShortMinor != null
                                ? formatMinor(
                                    row.summary.cardOverShortMinor,
                                    lang,
                                  )
                                : "-"}
                            </td>
                            <td>
                              {row.summary.shifts.some((shift) =>
                                exceedsVarianceAlert(
                                  shift.overShortMinor,
                                  shift.cardOverShortMinor,
                                  row.summary.varianceAlertMinor,
                                ),
                              ) ? (
                                <span className="ops-pay-badge is-cash">
                                  {text("Over threshold", "فوق الحد")}
                                </span>
                              ) : (
                                "-"
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="ops-quiet-button"
                                onClick={() => setSelectedDay(row)}
                              >
                                {text("View", "عرض")}
                              </button>{" "}
                              <a
                                className="ops-quiet-button"
                                href={`/cms/business-days/${row.id}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {text("Print", "طباعة")}
                              </a>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {selectedDay && (
                <div className="ops-shift-just-closed">
                  <DayReceiptStage
                    day={selectedDay}
                    logo={logo}
                    branches={menu.branches}
                    closeLabel={text("Close", "إغلاق")}
                    onClose={() => setSelectedDay(null)}
                    onPrintError={() => setError("PRINT_FAILED")}
                    text={text}
                  />
                </div>
              )}
            </section>
          )}
        </section>
      )}
      {pendingApproval && (
        <SupervisorPinPrompt
          branchId={activeBranch}
          action="cash_movement"
          title={
            pendingApproval.kind === "void"
              ? text(
                  "Approve cash movement void",
                  "الموافقة على إلغاء حركة النقد",
                )
              : pendingApproval.payload.kind === "safe_drop"
                ? text("Approve safe drop", "الموافقة على إيداع الخزنة")
                : text("Approve pay out", "الموافقة على الصرف")
          }
          onApproved={({ token }) => {
            const action = pendingApproval;
            setPendingApproval(null);
            if (action.kind === "record") {
              void submitRecordMovement(action.payload, token);
            } else {
              void submitVoidMovement(action.movementId, action.reason, token);
            }
          }}
          onClose={() => setPendingApproval(null)}
        />
      )}
    </section>
  );
}
