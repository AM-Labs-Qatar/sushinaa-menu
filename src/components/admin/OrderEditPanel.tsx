"use client";
import { useRef, useState } from "react";
import type { MenuData } from "@/cms/schema";
import { publicMenu } from "@/cms/schema";
import type { Role } from "@/cms/permissions";
import type { Dish, Selection } from "@/catalog/types";
import { cloneSelection } from "@/catalog/choice-group";
import { useLocale } from "@/i18n/locale";
import { useNotify } from "./Notices";
import {
  applyEdits,
  editableStatuses,
  editPreview,
  editReasonLabels,
  editReasons,
  orderTotals,
  type EditReason,
  type EditPreview,
  type OrderTotals,
  type ResolvedEdit,
  type WorkingLine,
} from "@/ordering/edits";
import { couponFromSnapshot } from "@/ordering/coupons/discount";
import { formatMinor, signedMinorAmount } from "@/lib/money";
import {
  choiceGroups,
  isOptionSelected,
  withChoice,
} from "@/ordering/choice-groups";
import { defaultSelection, unitPrice } from "@/ordering/price";
import type { OrderDetailData } from "@/ordering/contracts";
import { isPrintable } from "@/ordering/status";
import { staffEditApprovalAction } from "@/ordering/edit-approval";
import { useModal } from "./Fields";
import { SupervisorPinPrompt } from "./SupervisorPinPrompt";

type Line = OrderDetailData["currentLines"][number];
type SheetKind = "qty" | "price" | "modifier" | "discount" | "add";

export function OrderEditPanel({
  id,
  data,
  role,
  menu,
  onSaved,
  onReprint,
}: {
  id: string;
  data: OrderDetailData;
  role: Role;
  menu: MenuData;
  onSaved: () => Promise<void>;
  onReprint: () => void;
}) {
  const { lang } = useLocale();
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const notify = useNotify();
  const reasons = reasonLabels(lang);
  const pickup = publicMenu(menu, "pickup");
  const dishes = pickup.dishes;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetKind | null>(null);
  const [confirm, setConfirm] = useState<"void" | "compliment" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pinAction, setPinAction] = useState<"discount" | "edit_order" | null>(
    null,
  );
  const [pendingBody, setPendingBody] = useState<Record<
    string,
    unknown
  > | null>(null);
  const line = data.currentLines.find((item) => item.id === selectedId) ?? null;
  const dish = line
    ? dishes.find((item) => item.id === line.dishId)
    : undefined;
  const canEdit = (editableStatuses as readonly string[]).includes(data.status);
  const cancelled = data.status === "cancelled";
  const lineOn = Boolean(line && canEdit && !cancelled && !line.voided);
  const money = (minor: number) => formatMinor(minor, lang);
  const latest = new Map<string, OrderDetailData["edits"][number]>();
  let orderEdit: OrderDetailData["edits"][number] | null = null;
  for (const edit of data.edits) {
    if (edit.lineId) latest.set(edit.lineId, edit);
    else orderEdit = edit;
  }
  const totals = orderTotals({
    lines: data.currentLines,
    totalMinor: data.totalMinor,
  });
  const adjusted =
    data.amendedAt != null ||
    data.discounts.length > 0 ||
    data.currentLines.some((item) => item.voided || item.compliment);

  /** Mirror the server gate so the PIN prompt only opens when approval is required. */
  function approvalFor(
    body: Record<string, unknown>,
  ): "discount" | "edit_order" | null {
    const kind = body.kind;
    if (typeof kind !== "string") return "edit_order";
    const lineId = typeof body.lineId === "string" ? body.lineId : undefined;
    const qtyLine =
      kind === "qty" && lineId
        ? data.currentLines.find((item) => item.id === lineId)
        : undefined;
    return staffEditApprovalAction({
      role,
      status: data.status,
      paidAt: data.paidAt,
      kind: kind as Parameters<typeof staffEditApprovalAction>[0]["kind"],
      currentQuantity: qtyLine?.quantity,
      nextQuantity:
        kind === "qty" && typeof body.quantity === "number"
          ? body.quantity
          : undefined,
      expandsFreeEntitlement: expandsFreeEntitlementFor(
        kind,
        body,
        data,
        qtyLine,
        menu,
      ),
    });
  }

  async function send(body: Record<string, unknown>, approvalToken?: string) {
    if (busy) return false;
    const needed = approvalToken ? null : approvalFor(body);
    if (needed) {
      setPendingBody(body);
      setPinAction(needed);
      return false;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${id}/edits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          ...(approvalToken ? { approvalToken } : {}),
        }),
      });
      const payload = (await response.json()) as { code?: string };
      if (!response.ok) {
        setError(
          payload.code === "INCREASE_ON_PAID_ORDER"
            ? text(
                "A paid order cannot be increased.",
                "لا يمكن زيادة طلب مدفوع.",
              )
            : payload.code === "BELOW_ZERO"
              ? text(
                  "That discount is larger than the amount due.",
                  "هذا الخصم أكبر من المبلغ المستحق.",
                )
              : payload.code === "FORBIDDEN"
                ? text(
                    "Only an admin can compliment an item.",
                    "فقط المسؤول يمكنه إهداء صنف.",
                  )
                : payload.code === "APPROVAL_REQUIRED" ||
                    payload.code === "APPROVAL_INVALID"
                  ? text(
                      "Ask a supervisor to approve this first.",
                      "اطلب من المشرف الموافقة أولاً.",
                    )
                  : text("This edit was rejected.", "تم رفض هذا التعديل."),
        );
        return false;
      }
      setSheet(null);
      setConfirm(null);
      notify({ tone: "ok", text: text("Order saved", "تم حفظ الطلب") });
      await onSaved();
      return true;
    } catch {
      setError(text("This edit was rejected.", "تم رفض هذا التعديل."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function open(kind: SheetKind) {
    setError("");
    setSheet(kind);
  }

  return (
    <div className="order-edit">
      <section className="admin-card order-edit-card">
        <div className="order-edit-head">
          <h3>{text("Items", "الأصناف")}</h3>
          <small>
            {line
              ? text(
                  `Selected: ${lang === "ar" ? line.nameAr || line.name : line.name}`,
                  `المحدد: ${line.nameAr || line.name}`,
                )
              : text("Select a line to edit it.", "اختر صنفاً لتعديله.")}
          </small>
        </div>
        <ul className="order-edit-lines">
          {data.currentLines.map((item) => {
            const edit = latest.get(item.id);
            const name = lang === "ar" ? item.nameAr || item.name : item.name;
            const added = item.id.startsWith("A-");
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="order-edit-line"
                  aria-pressed={item.id === selectedId}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span className={item.voided ? "order-edit-void" : undefined}>
                    <span className="order-edit-name">{name}</span>
                    {edit && (
                      <small>
                        {reasons[edit.reasonCode as EditReason] ||
                          edit.reasonCode}
                        {edit.note ? ` · ${edit.note}` : ""}
                      </small>
                    )}
                  </span>
                  <span className="order-edit-meta">
                    {item.voided && (
                      <span className="admin-pill off">
                        {text("Void", "ملغى")}
                      </span>
                    )}
                    {item.compliment && (
                      <span className="admin-pill">{text("Comp", "هدية")}</span>
                    )}
                    {added && !item.voided && (
                      <span className="admin-pill">
                        {text("Added", "مضاف")}
                      </span>
                    )}
                    <span>×{item.quantity}</span>
                    <span dir="ltr">
                      {money(item.voided ? 0 : item.unitMinor * item.quantity)}
                    </span>
                    <span aria-hidden="true">{lang === "ar" ? "‹" : "›"}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {orderEdit && (
          <small className="order-edit-note">
            {reasons[orderEdit.reasonCode as EditReason] ||
              orderEdit.reasonCode}
            {orderEdit.note ? ` · ${orderEdit.note}` : ""}
          </small>
        )}
        <div className="order-edit-sum">
          {adjusted && (
            <>
              <p>
                <span>{text("Subtotal", "المجموع الفرعي")}</span>
                <span dir="ltr">{money(totals.subtotalMinor)}</span>
              </p>
              <p>
                <span>{text("Discounts & comps", "الخصومات والهدايا")}</span>
                <span dir="ltr">{money(-totals.discountMinor)}</span>
              </p>
            </>
          )}
          <p>
            <span>{text("Total", "الإجمالي")}</span>
            <strong dir="ltr">{money(totals.totalMinor)}</strong>
          </p>
        </div>
      </section>
      <div className="admin-savebar order-edit-bar">
        <div className="order-edit-group">
          <button
            type="button"
            disabled={!lineOn || busy}
            onClick={() => open("qty")}
          >
            {text("Qty", "الكمية")}
          </button>
          <button
            type="button"
            disabled={!lineOn || busy}
            onClick={() => open("price")}
          >
            {text("Price", "السعر")}
          </button>
          <button
            type="button"
            disabled={
              !lineOn ||
              busy ||
              !dish ||
              choiceGroups(dish, line?.selection ?? {}, lang).length === 0
            }
            onClick={() => open("modifier")}
          >
            {text("Modifier", "الخيار")}
          </button>
          <button
            type="button"
            disabled={!canEdit || cancelled || busy}
            onClick={() => open("discount")}
          >
            {text("Discount", "خصم")}
          </button>
          <button
            type="button"
            disabled={!lineOn || busy || role !== "admin"}
            onClick={() => {
              setError("");
              setConfirm("compliment");
            }}
          >
            {text("Comp", "هدية")}
          </button>
          <button
            type="button"
            className="danger"
            disabled={!lineOn || busy}
            onClick={() => {
              setError("");
              setConfirm("void");
            }}
          >
            {text("Void", "إلغاء الصنف")}
          </button>
          <button
            type="button"
            disabled={!canEdit || cancelled || Boolean(data.paidAt) || busy}
            onClick={() => open("add")}
          >
            {text("Add item", "إضافة صنف")}
          </button>
          <button
            type="button"
            disabled={cancelled || busy || !isPrintable(data.status)}
            onClick={onReprint}
          >
            {text("Reprint kitchen", "إعادة طباعة المطبخ")}
          </button>
        </div>
      </div>
      {sheet && (
        <EditSheet
          kind={sheet}
          line={line}
          dish={dish}
          dishes={dishes}
          categories={pickup.categories}
          data={data}
          totals={totals}
          busy={busy}
          error={error}
          reasons={reasons}
          text={text}
          lang={lang}
          money={money}
          onClose={() => {
            setSheet(null);
            setError("");
          }}
          onApply={(body) => void send(body)}
        />
      )}
      {confirm && line && (
        <ConfirmEdit
          kind={confirm}
          line={line}
          data={data}
          totals={totals}
          busy={busy}
          error={error}
          reasons={reasons}
          text={text}
          lang={lang}
          money={money}
          onCancel={() => setConfirm(null)}
          onApply={(reason, noteText) =>
            void send({
              kind: confirm,
              lineId: line.id,
              reasonCode: reason,
              ...(noteText.trim() ? { note: noteText.trim() } : {}),
            })
          }
        />
      )}
      {pinAction && pendingBody && (
        <SupervisorPinPrompt
          branchId={data.branchId}
          action={pinAction}
          orderId={id}
          title={
            pinAction === "discount"
              ? text(
                  "Supervisor approval for discount",
                  "موافقة المشرف على الخصم",
                )
              : text("Supervisor approval to edit", "موافقة المشرف على التعديل")
          }
          onApproved={({ token }) => {
            setPinAction(null);
            const body = pendingBody;
            setPendingBody(null);
            void send(body, token);
          }}
          onClose={() => {
            setPinAction(null);
            setPendingBody(null);
          }}
        />
      )}
    </div>
  );
}

function reasonLabels(lang: "en" | "ar"): Record<EditReason, string> {
  return Object.fromEntries(
    editReasons.map((reason) => [reason, editReasonLabels[reason][lang]]),
  ) as Record<EditReason, string>;
}

function asWorking(lines: Line[]): WorkingLine[] {
  return lines.map((line, index) => ({
    ...line,
    categoryNameAr: "",
    categoryOrder: index,
    selection: cloneSelection(line.selection),
    discount: line.discount ? { ...line.discount } : null,
  }));
}

function lineNetsFree(line: Line): boolean {
  if (line.compliment || line.unitMinor <= 0) return true;
  if (!line.discount) return false;
  const gross = line.unitMinor * line.quantity;
  const off =
    line.discount.mode === "percent"
      ? Math.round((gross * line.discount.bp) / 10_000)
      : line.discount.amountMinor;
  return gross - off <= 0;
}

/** Client mirror of the server total comparison for additive free/waived edits. */
function expandsFreeEntitlementFor(
  kind: string,
  body: Record<string, unknown>,
  data: OrderDetailData,
  qtyLine: Line | undefined,
  menu: MenuData,
): boolean | undefined {
  if (kind === "qty") {
    if (!qtyLine) return true;
    if (lineNetsFree(qtyLine)) return true;
    // Order-level waiver: total already flat while a live line still has value.
    if (
      data.totalMinor <= 0 &&
      data.discounts.some((item) => item.scope === "order")
    )
      return true;
    return false;
  }
  if (kind === "add_item") {
    if (data.totalMinor > 0) return false;
    if (data.discounts.some((item) => item.scope === "order")) return true;
    const dishId = typeof body.dishId === "string" ? body.dishId : "";
    const quantity = typeof body.quantity === "number" ? body.quantity : 0;
    const selection =
      body.selection && typeof body.selection === "object"
        ? (body.selection as Selection)
        : null;
    if (!dishId || quantity < 1 || !selection) return false;
    const dish = publicMenu(menu, "pickup").dishes.find(
      (item) => item.id === dishId,
    );
    if (!dish) return false;
    try {
      const projected = applyEdits(
        asWorking(data.currentLines),
        [
          {
            kind: "add_item",
            line: {
              id: "preview",
              dishId,
              name: dish.name,
              nameAr: dish.nameAr,
              quantity,
              unitMinor: Math.round(unitPrice(dish, selection) * 100),
              note: "",
              voided: false,
              compliment: false,
              discount: null,
              selection,
              categoryName: "",
              categoryNameAr: "",
              categoryOrder: 0,
            },
          },
        ],
        couponFromSnapshot(data.snapshot.coupon),
      );
      return projected.totalMinor <= data.totalMinor;
    } catch {
      return true;
    }
  }
  return undefined;
}

function EditSheet({
  kind,
  line,
  dish,
  dishes,
  categories,
  data,
  totals,
  busy,
  error,
  reasons,
  text,
  lang,
  money,
  onClose,
  onApply,
}: {
  kind: SheetKind;
  line: Line | null;
  dish: Dish | undefined;
  dishes: Dish[];
  categories: MenuData["categories"];
  data: OrderDetailData;
  totals: OrderTotals;
  busy: boolean;
  error: string;
  reasons: Record<EditReason, string>;
  text: (en: string, ar: string) => string;
  lang: "en" | "ar";
  money: (minor: number) => string;
  onClose: () => void;
  onApply: (body: Record<string, unknown>) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  const [raw, setRaw] = useState(
    kind === "qty"
      ? String(line?.quantity ?? 1)
      : kind === "price"
        ? ((line?.unitMinor ?? 0) / 100).toFixed(2)
        : "10",
  );
  const [mode, setMode] = useState<"percent" | "amount">("percent");
  const [scope, setScope] = useState<"line" | "order">(
    line && !line.voided ? "line" : "order",
  );
  const [reasonCode, setReason] = useState<EditReason>("customer_request");
  const [note, setNote] = useState("");
  const [selection, setSelection] = useState<Selection>(
    line?.selection ? cloneSelection(line.selection) : {},
  );
  const [query, setQuery] = useState("");
  const [addDish, setAddDish] = useState<Dish | null>(null);
  const [addCategory, setAddCategory] = useState("");
  // Same browsing as Staff Punch: only categories that still have pickup dishes, search within the chosen category.
  const addCategories = categories.filter((category) =>
    dishes.some((item) => item.section === category.id),
  );
  const addQuery = query.trim();
  const addResults = dishes.filter(
    (item) =>
      (!addCategory || item.section === addCategory) &&
      (!addQuery ||
        item.name.toLowerCase().includes(addQuery.toLowerCase()) ||
        item.nameAr.includes(addQuery) ||
        item.id.includes(addQuery.toLowerCase())),
  );
  const [addQty, setAddQty] = useState(1);
  // Same base price Staff Punch shows on its dish tiles.
  const basePrice = (item: Dish) =>
    formatMinor(
      Math.round(unitPrice(item, defaultSelection(item)) * 100),
      lang,
    );
  const title = {
    qty: text("Quantity", "الكمية"),
    price: text("Price", "السعر"),
    modifier: text("Modifier", "الخيار"),
    discount: text("Discount", "خصم"),
    add: text("Add item", "إضافة صنف"),
  }[kind];
  const applyLabel = {
    qty: text("Change quantity", "تغيير الكمية"),
    price: text("Change price", "تغيير السعر"),
    modifier: text("Update modifier", "تحديث الخيار"),
    discount: text("Apply discount", "تطبيق الخصم"),
    add: text("Add item", "إضافة صنف"),
  }[kind];
  const activeDish = kind === "add" ? addDish : dish;
  const groups = activeDish
    ? choiceGroups(activeDish, kind === "add" ? selection : selection, lang)
    : [];
  let edit: ResolvedEdit | null = null;
  const qty = Number(raw);
  const decimal = Number(raw);
  if (kind === "qty" && line && Number.isInteger(qty) && qty >= 1 && qty <= 20)
    edit = { kind: "qty", lineId: line.id, quantity: qty };
  if (kind === "price" && line && Number.isFinite(decimal) && decimal >= 0)
    edit = {
      kind: "line_price",
      lineId: line.id,
      unitMinor: Math.round(decimal * 100),
    };
  if (kind === "modifier" && line && activeDish)
    edit = {
      kind: "modifier",
      lineId: line.id,
      selection,
      unitMinor: Math.round(unitPrice(activeDish, selection) * 100),
    };
  if (
    kind === "discount" &&
    Number.isFinite(decimal) &&
    decimal > 0 &&
    (mode === "amount" || decimal <= 100)
  ) {
    const discount =
      mode === "percent"
        ? { mode: "percent" as const, bp: Math.round(decimal * 100) }
        : { mode: "amount" as const, amountMinor: Math.round(decimal * 100) };
    edit =
      scope === "line" && line && !line.voided
        ? { kind: "line_discount", lineId: line.id, discount }
        : { kind: "order_discount", discount };
  }
  if (kind === "add" && addDish && addQty >= 1 && addQty <= 20) {
    edit = {
      kind: "add_item",
      line: {
        id: "preview",
        dishId: addDish.id,
        name: addDish.name,
        nameAr: addDish.nameAr,
        quantity: addQty,
        unitMinor: Math.round(unitPrice(addDish, selection) * 100),
        note: "",
        voided: false,
        compliment: false,
        discount: null,
        selection,
        categoryName: "",
        categoryNameAr: "",
        categoryOrder: 0,
      },
    };
  }
  let next = totals;
  let previewError = "";
  if (edit) {
    try {
      next = orderTotals(
        applyEdits(
          asWorking(data.currentLines),
          [edit],
          couponFromSnapshot(data.snapshot.coupon),
        ),
      );
    } catch {
      previewError = text(
        "That discount is larger than the amount due.",
        "هذا الخصم أكبر من المبلغ المستحق.",
      );
    }
  }
  const preview = editPreview(totals, next, {
    paid: Boolean(data.paidAt),
    owedBackMinor: data.owedBackMinor,
  });
  const increase = preview.blocked;
  const blocked = increase || Boolean(previewError);
  const body =
    kind === "add" && addDish
      ? { kind: "add_item", dishId: addDish.id, selection, quantity: addQty }
      : edit?.kind === "qty"
        ? { kind: "qty", lineId: line?.id, quantity: edit.quantity }
        : edit?.kind === "line_price"
          ? { kind: "line_price", lineId: line?.id, unitMinor: edit.unitMinor }
          : edit?.kind === "modifier"
            ? { kind: "modifier", lineId: line?.id, selection: edit.selection }
            : edit?.kind === "line_discount"
              ? { kind: "line_discount", lineId: line?.id, ...edit.discount }
              : edit?.kind === "order_discount"
                ? { kind: "order_discount", ...edit.discount }
                : null;
  const payload = body && {
    ...body,
    reasonCode,
    ...(note.trim() ? { note: note.trim() } : {}),
  };

  return (
    <dialog ref={ref} className="order-edit-dialog" onClose={onClose}>
      <div className="admin-dialog-head">
        <h2>{title}</h2>
      </div>
      <div className="admin-dialog-body">
        {(error || previewError || increase) && (
          <p role="alert" className="staff-error">
            {error ||
              previewError ||
              text(
                "A paid order cannot be increased.",
                "لا يمكن زيادة طلب مدفوع.",
              )}
          </p>
        )}
        <div className="order-edit-grid">
          <div className="order-edit-fields">
            {kind === "qty" && (
              <div className="order-edit-stepper">
                <button
                  type="button"
                  onClick={() => setRaw(String(Math.max(1, qty - 1)))}
                  aria-label={text("Decrease", "إنقاص")}
                >
                  −
                </button>
                <input
                  inputMode="numeric"
                  aria-label={text("Quantity", "الكمية")}
                  value={raw}
                  onChange={(event) => setRaw(event.target.value)}
                />
                <button
                  type="button"
                  onClick={() =>
                    setRaw(
                      String(
                        Math.min(20, (Number.isFinite(qty) ? qty : 0) + 1),
                      ),
                    )
                  }
                  aria-label={text("Increase", "زيادة")}
                >
                  +
                </button>
              </div>
            )}
            {kind === "price" && (
              <label>
                {text("Unit price", "سعر الوحدة")}
                <input
                  inputMode="decimal"
                  value={raw}
                  onChange={(event) => setRaw(event.target.value)}
                />
              </label>
            )}
            {kind === "discount" && (
              <>
                <div
                  className="admin-tabs"
                  role="tablist"
                  aria-label={text("Discount", "خصم")}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === "line"}
                    disabled={!line || line.voided}
                    onClick={() => setScope("line")}
                  >
                    {text("This item", "هذا الصنف")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={scope === "order"}
                    onClick={() => setScope("order")}
                  >
                    {text("Whole order", "الطلب كامل")}
                  </button>
                </div>
                <div className="admin-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "percent"}
                    onClick={() => setMode("percent")}
                  >
                    {text("Percent", "نسبة")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === "amount"}
                    onClick={() => setMode("amount")}
                  >
                    {text("Amount", "مبلغ")}
                  </button>
                </div>
                <label>
                  {mode === "percent"
                    ? text("Percent", "نسبة")
                    : text("Amount", "مبلغ")}
                  <input
                    inputMode="decimal"
                    value={raw}
                    onChange={(event) => setRaw(event.target.value)}
                  />
                </label>
              </>
            )}
            {kind === "add" && !addDish && (
              <>
                <label>
                  {text("Add item", "إضافة صنف")}
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={text("Search the menu", "ابحث في القائمة")}
                  />
                </label>
                <div
                  className="staff-punch-cats order-edit-cats"
                  role="tablist"
                  aria-label={text("Categories", "التصنيفات")}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!addCategory}
                    onClick={() => setAddCategory("")}
                  >
                    {text("All", "الكل")}
                  </button>
                  {addCategories.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      role="tab"
                      aria-selected={addCategory === category.id}
                      onClick={() => setAddCategory(category.id)}
                    >
                      {lang === "ar"
                        ? category.nameAr || category.name
                        : category.name}
                    </button>
                  ))}
                </div>
                <ul
                  className="order-edit-results"
                  aria-label={text("Menu items", "أصناف القائمة")}
                >
                  {addResults.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setAddDish(item);
                          setSelection(defaultSelection(item));
                        }}
                      >
                        <span>
                          {lang === "ar" ? item.nameAr || item.name : item.name}
                        </span>
                        <span className="staff-punch-dish-price" dir="ltr">
                          {basePrice(item)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {!addResults.length && (
                  <p className="ops-inline-message">
                    {text("No items match.", "لا توجد أصناف مطابقة.")}
                  </p>
                )}
              </>
            )}
            {kind === "add" && addDish && (
              <div className="order-edit-picked">
                <span className="order-edit-picked-name">
                  {lang === "ar"
                    ? addDish.nameAr || addDish.name
                    : addDish.name}
                </span>
                <span className="staff-punch-dish-price" dir="ltr">
                  {basePrice(addDish)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAddDish(null);
                    setAddQty(1);
                  }}
                >
                  {text("Switch", "تبديل")}
                </button>
              </div>
            )}
            {kind === "add" && addDish && (
              <div className="order-edit-stepper">
                <button
                  type="button"
                  onClick={() => setAddQty(Math.max(1, addQty - 1))}
                  aria-label={text("Decrease", "إنقاص")}
                >
                  −
                </button>
                <input
                  inputMode="numeric"
                  aria-label={text("Quantity", "الكمية")}
                  value={String(addQty)}
                  onChange={(event) => setAddQty(Number(event.target.value))}
                />
                <button
                  type="button"
                  onClick={() => setAddQty(Math.min(20, addQty + 1))}
                  aria-label={text("Increase", "زيادة")}
                >
                  +
                </button>
              </div>
            )}
            {groups.length > 0 &&
              (kind === "modifier" || (kind === "add" && addDish)) &&
              groups.map((group) => (
                <div key={group.key}>
                  <p>
                    {group.label}
                    {group.selectMany
                      ? ` (${text("select 1+", "اختر ١ أو أكثر")})`
                      : ""}
                  </p>
                  <div className="admin-tabs" role="tablist">
                    {group.options.map((option) => {
                      const on = isOptionSelected(
                        selection,
                        group.key,
                        option.value,
                      );
                      return (
                        <button
                          type="button"
                          role="tab"
                          key={option.value}
                          aria-selected={on}
                          onClick={() =>
                            activeDish &&
                            setSelection(
                              withChoice(
                                activeDish,
                                selection,
                                group.key,
                                option.value,
                              ),
                            )
                          }
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            <label>
              {text("Reason", "السبب")}
              <select
                value={reasonCode}
                onChange={(event) =>
                  setReason(event.target.value as EditReason)
                }
              >
                {editReasons.map((reason) => (
                  <option key={reason} value={reason}>
                    {reasons[reason]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {text("Note", "ملاحظة")}
              <textarea
                value={note}
                maxLength={140}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          </div>
          <div className="order-edit-side">
            <TotalsRows
              preview={preview}
              text={text}
              money={money}
              lang={lang}
            />
          </div>
        </div>
      </div>
      <div className="admin-dialog-foot">
        <button type="button" onClick={onClose}>
          {text("Cancel", "إلغاء")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !payload || blocked}
          onClick={() => payload && onApply(payload)}
        >
          {applyLabel}
        </button>
      </div>
    </dialog>
  );
}

/** Live totals for a sheet or confirm. Every row describes the order after the change; "was" sits under the new total only when it moves. */
function TotalsRows({
  preview,
  text,
  money,
  lang,
}: {
  preview: EditPreview;
  text: (en: string, ar: string) => string;
  money: (minor: number) => string;
  lang: "en" | "ar";
}) {
  return (
    <>
      <p>
        <span>{text("Subtotal", "المجموع الفرعي")}</span>
        <span dir="ltr">{money(preview.subtotalMinor)}</span>
      </p>
      <p>
        <span>{text("Change", "التغيير")}</span>
        <span dir="ltr">
          {signedMinorAmount(preview.changeMinor)} {text("QAR", "ر.ق")}
        </span>
      </p>
      <p className="order-edit-new-total">
        <span>{text("New total", "الإجمالي الجديد")}</span>
        <span>
          <strong dir="ltr">{money(preview.totalMinor)}</strong>
          {preview.wasMinor != null && (
            <small>
              {lang === "ar" ? "كان " : "was "}
              <span dir="ltr">{money(preview.wasMinor)}</span>
            </small>
          )}
        </span>
      </p>
      {preview.owedBackMinor != null && (
        <p>
          <span>{text("Owed back", "المبلغ المسترد")}</span>
          <span dir="ltr">{money(preview.owedBackMinor)}</span>
        </p>
      )}
    </>
  );
}

function ConfirmEdit({
  kind,
  line,
  data,
  totals,
  busy,
  error,
  reasons,
  text,
  lang,
  money,
  onCancel,
  onApply,
}: {
  kind: "void" | "compliment";
  line: Line;
  data: OrderDetailData;
  totals: OrderTotals;
  busy: boolean;
  error: string;
  reasons: Record<EditReason, string>;
  text: (en: string, ar: string) => string;
  lang: "en" | "ar";
  money: (minor: number) => string;
  onCancel: () => void;
  onApply: (reason: EditReason, note: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  const [reasonCode, setReason] = useState<EditReason>("customer_request");
  const [note, setNote] = useState("");
  let next = totals;
  let rejected = false;
  try {
    next = orderTotals(
      applyEdits(
        asWorking(data.currentLines),
        [
          kind === "void"
            ? { kind: "void", lineId: line.id }
            : { kind: "compliment", lineId: line.id },
        ],
        couponFromSnapshot(data.snapshot.coupon),
      ),
    );
  } catch {
    rejected = true;
  }
  const preview = editPreview(totals, next, {
    paid: Boolean(data.paidAt),
    owedBackMinor: data.owedBackMinor,
  });
  const name = lang === "ar" ? line.nameAr || line.name : line.name;
  return (
    <dialog
      ref={ref}
      className="order-edit-dialog order-edit-confirm"
      onClose={onCancel}
      aria-labelledby="order-edit-confirm-title"
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(reasonCode, note);
        }}
      >
        <div className="admin-dialog-head">
          <h2 id="order-edit-confirm-title">
            {kind === "void"
              ? text("Void this line?", "إلغاء هذا الصنف؟")
              : text("Comp this line?", "إهداء هذا الصنف؟")}
          </h2>
        </div>
        <div className="admin-dialog-body">
          {error && (
            <p role="alert" className="staff-error">
              {error}
            </p>
          )}
          <div className="admin-confirm">
            <p>
              <span>
                {name} ×{line.quantity}
              </span>
              <span dir="ltr">{money(line.unitMinor * line.quantity)}</span>
            </p>
            {!rejected && (
              <TotalsRows
                preview={preview}
                text={text}
                money={money}
                lang={lang}
              />
            )}
          </div>
          <label>
            {text("Reason", "السبب")}
            <select
              aria-label={text("Reason", "السبب")}
              value={reasonCode}
              onChange={(event) => setReason(event.target.value as EditReason)}
            >
              {editReasons.map((reason) => (
                <option key={reason} value={reason}>
                  {reasons[reason]}
                </option>
              ))}
            </select>
          </label>
          <label>
            {text("Note", "ملاحظة")}
            <textarea
              aria-label={text("Note", "ملاحظة")}
              value={note}
              maxLength={140}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </div>
        <div className="admin-dialog-foot">
          <button type="button" onClick={onCancel}>
            {text("Cancel", "إلغاء")}
          </button>
          <button
            className={kind === "void" ? "danger" : "primary"}
            disabled={busy || rejected}
            type="submit"
          >
            {kind === "void"
              ? text("Void line", "إلغاء الصنف")
              : text("Comp line", "إهداء الصنف")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
