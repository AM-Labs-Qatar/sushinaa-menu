"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MenuData } from "@/cms/schema";
import { publicMenu } from "@/cms/schema";
import type { Dish, Selection } from "@/catalog/types";
import { cloneSelection } from "@/catalog/choice-group";
import { useLocale } from "@/i18n/locale";
import { configuredBranches } from "@/branches/branches";
import { menuHasOrderingMode } from "@/branches/ordering-modes";
import {
  choiceGroups,
  isOptionSelected,
  withChoice,
} from "@/ordering/choice-groups";
import { formatOrderNumber } from "@/ordering/order-number";
import {
  defaultSelection,
  isSelectionComplete,
  selectionLabel,
  serializeSelection,
  unitPrice,
} from "@/ordering/price";
import { formatMinor } from "@/lib/money";
import {
  knownCouponMessage,
  readCouponQuote,
  type AppliedCoupon,
  type CouponRejection,
} from "@/components/checkout/CouponField";
import { printKitchenCopies } from "./print-ticket";
import { OpsIcon } from "./OperationsUI";
import {
  AUTO_PRINT_EVENT,
  AUTO_PRINT_STORAGE_KEY as AUTO_PRINT,
  autoPrintEnabled,
} from "@/ordering/live-auto-print";
import { claimAndPrintStaffOrder } from "@/ordering/staff-punch-print";
import {
  clearStaffPunchCart,
  readStaffPunchCart,
  rehydratePunchLines,
  writeStaffPunchCart,
} from "@/ordering/staff-punch-cart";
import { isSimplePunchDish } from "@/ordering/staff-punch-simple";

async function autoPrintStaffOrder(
  id: string,
): Promise<"skipped" | "printed" | "failed"> {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(AUTO_PRINT);
  } catch {
    /* Optional preference. */
  }
  return claimAndPrintStaffOrder(id, {
    storedPreference: stored,
    printFn: printKitchenCopies,
  });
}

type PunchLine = {
  key: string;
  dish: Dish;
  selection: Selection;
  quantity: number;
  note: string;
  unitMinor: number;
};

type Props = {
  menu: MenuData;
  branchId?: string;
};

type PlacedCue = { orderNumber: number; plate: string };

type PunchAttempt = { body: string; key: string };

function newIdempotencyKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function cloneSel(sel: Selection): Selection {
  return cloneSelection(sel);
}

export function StaffPunch({ menu, branchId }: Props) {
  const { lang, t } = useLocale();
  const ar = lang === "ar";
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const branches = configuredBranches(menu.branches).filter((b) =>
    menuHasOrderingMode(menu.branches, b.slug, "staff"),
  );
  const [branch, setBranch] = useState(() =>
    branchId && branches.some((b) => b.slug === branchId)
      ? branchId
      : (branches[0]?.slug ?? ""),
  );
  const [plate, setPlate] = useState("");
  const [phone, setPhone] = useState("");
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [lines, setLines] = useState<PunchLine[]>([]);
  const [pick, setPick] = useState<Dish | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [units, setUnits] = useState<Selection[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [activeUnit, setActiveUnit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [placed, setPlaced] = useState<PlacedCue | null>(null);
  const [printFailedId, setPrintFailedId] = useState<string | null>(null);
  const [printRetrying, setPrintRetrying] = useState(false);
  const [couponDraft, setCouponDraft] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<AppliedCoupon | null>(
    null,
  );
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponMessage, setCouponMessage] = useState("");
  const [autoPrint, setAutoPrint] = useState(false);
  /** One key per punch attempt — renew only after success or when the cart body changes. */
  const attempt = useRef<PunchAttempt | null>(null);
  const skipCartSave = useRef(true);
  const lineSeq = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        setAutoPrint(autoPrintEnabled(localStorage.getItem(AUTO_PRINT)));
      } catch {
        /* Optional preference. */
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    skipCartSave.current = true;
    const timer = window.setTimeout(() => {
      try {
        const stored = readStaffPunchCart(branch, localStorage);
        const restored = rehydratePunchLines(
          stored.lines,
          publicMenu(menu, "pickup").dishes,
        );
        setLines(
          restored.map((line) => ({
            key: line.key,
            dish: line.dish,
            selection: line.selection,
            quantity: line.quantity,
            note: line.note,
            unitMinor: line.unitMinor,
          })),
        );
        setPlate(stored.plate);
        setPhone(stored.phone);
        setCouponDraft(stored.couponCode);
        attempt.current = stored.attempt;
      } catch {
        setLines([]);
        attempt.current = null;
      }
      skipCartSave.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [branch, menu]);

  useEffect(() => {
    if (!branch || skipCartSave.current) return;
    try {
      writeStaffPunchCart(
        branch,
        {
          lines: lines.map((line) => ({
            key: line.key,
            dishId: line.dish.id,
            selection: line.selection,
            quantity: line.quantity,
            note: line.note,
            unitMinor: line.unitMinor,
          })),
          plate,
          phone,
          couponCode: appliedCoupon?.code ?? couponDraft,
          attempt: attempt.current,
        },
        localStorage,
      );
    } catch {
      /* Optional persistence. */
    }
  }, [appliedCoupon, branch, couponDraft, lines, phone, plate]);

  function toggleAutoPrint() {
    const next = !autoPrint;
    setAutoPrint(next);
    try {
      localStorage.setItem(AUTO_PRINT, String(next));
      window.dispatchEvent(new Event(AUTO_PRINT_EVENT));
    } catch {
      /* Optional preference. */
    }
  }

  useEffect(() => {
    if (!placed) return;
    const timer = window.setTimeout(() => setPlaced(null), 5000);
    return () => window.clearTimeout(timer);
  }, [placed]);

  const dishes = publicMenu(menu, "pickup").dishes;
  const categories = useMemo(() => {
    const ids = new Set(dishes.map((d) => d.section));
    return [...menu.categories]
      .filter((c) => ids.has(c.id))
      .sort((a, b) => a.order - b.order);
  }, [dishes, menu.categories]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return dishes.filter((d) => {
      if (categoryId && d.section !== categoryId) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.nameAr.includes(query.trim()) ||
        d.id.includes(q)
      );
    });
  }, [dishes, categoryId, query]);

  const totalMinor = lines.reduce(
    (n, line) => n + line.unitMinor * line.quantity,
    0,
  );
  const sel = units[Math.min(activeUnit, Math.max(0, units.length - 1))] ?? {};

  function openDish(dish: Dish) {
    const seed = defaultSelection(dish);
    setPlaced(null);
    setEditKey(null);
    setPick(dish);
    setUnits([seed]);
    setNotes([""]);
    setActiveUnit(0);
    setError("");
  }

  function punchDish(dish: Dish) {
    if (!isSimplePunchDish(dish)) {
      openDish(dish);
      return;
    }
    const selection = defaultSelection(dish);
    const unitMinor = Math.round(unitPrice(dish, selection) * 100);
    const bucket = `${serializeSelection(selection)}|`;
    setPlaced(null);
    setError("");
    setLines((prev) => {
      const match = prev.find(
        (line) =>
          line.dish.id === dish.id &&
          `${serializeSelection(line.selection)}|${line.note}` === bucket,
      );
      if (match) {
        return prev.map((line) =>
          line.key === match.key
            ? { ...line, quantity: Math.min(20, line.quantity + 1) }
            : line,
        );
      }
      return [
        ...prev,
        {
          key: `${dish.id}-${++lineSeq.current}`,
          dish,
          selection,
          quantity: 1,
          note: "",
          unitMinor,
        },
      ];
    });
    clearAppliedCoupon();
  }

  function editLine(line: PunchLine) {
    setPlaced(null);
    setEditKey(line.key);
    setPick(line.dish);
    setUnits(
      Array.from({ length: line.quantity }, () => cloneSel(line.selection)),
    );
    setNotes(Array.from({ length: line.quantity }, () => line.note));
    setActiveUnit(0);
    setError("");
  }

  function bumpLine(key: string, delta: number) {
    setLines((prev) =>
      prev.flatMap((line) => {
        if (line.key !== key) return [line];
        const quantity = line.quantity + delta;
        if (quantity < 1) return [];
        return [{ ...line, quantity: Math.min(20, quantity) }];
      }),
    );
    clearAppliedCoupon();
  }

  function changeQty(next: number) {
    if (!pick) return;
    const count = Math.max(1, Math.min(20, next));
    setUnits((prev) => {
      if (count === prev.length) return prev;
      if (count < prev.length) return prev.slice(0, count);
      const seed = prev[prev.length - 1] ?? defaultSelection(pick);
      return [
        ...prev,
        ...Array.from({ length: count - prev.length }, () => cloneSel(seed)),
      ];
    });
    setNotes((prev) => Array.from({ length: count }, (_, i) => prev[i] ?? ""));
    setActiveUnit((i) => Math.min(i, count - 1));
  }

  function setShown(next: Selection) {
    setUnits((prev) =>
      prev.map((item, index) => (index === activeUnit ? next : item)),
    );
  }

  function addLine() {
    if (!pick) return;
    if (!units.every((item) => isSelectionComplete(pick, item))) {
      setError(
        text(
          "Choose the required options for each item.",
          "اختر الخيارات المطلوبة لكل قطعة.",
        ),
      );
      return;
    }
    const stamp = ++lineSeq.current;
    const merged = new Map<string, PunchLine>();
    units.forEach((selection, index) => {
      const note = (notes[index] ?? "").trim();
      const unitMinor = Math.round(unitPrice(pick, selection) * 100);
      const bucket = `${serializeSelection(selection)}|${note}`;
      const existing = merged.get(bucket);
      if (existing) existing.quantity += 1;
      else {
        merged.set(bucket, {
          key: `${pick.id}-${stamp}-${index}`,
          dish: pick,
          selection,
          quantity: 1,
          note,
          unitMinor,
        });
      }
    });
    setLines((prev) => {
      const kept = editKey ? prev.filter((line) => line.key !== editKey) : prev;
      return [...kept, ...merged.values()];
    });
    setPick(null);
    setEditKey(null);
    clearAppliedCoupon();
  }

  /** A coupon quotes the cart as it stands; a changed cart needs a fresh quote. */
  function clearAppliedCoupon() {
    setAppliedCoupon(null);
    setCouponMessage("");
  }

  /** Preview a POS coupon against the cart subtotal, through the staff preview route. */
  async function applyCoupon() {
    const code = couponDraft.trim();
    if (!code || couponBusy || !totalMinor) return;
    setCouponBusy(true);
    setCouponMessage("");
    try {
      const response = await fetch("/api/admin/orders/coupon-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A part-typed phone is left out; the punch itself checks the full number.
        body: JSON.stringify({
          code,
          subtotalMinor: totalMinor,
          branchId: branch,
          phone: phone.length === 8 ? phone : "",
        }),
      });
      const data = (await response.json()) as CouponRejection & {
        discountMinor?: unknown;
        totalMinor?: unknown;
      };
      const quote = readCouponQuote(data, totalMinor);
      if (!response.ok || !quote) {
        setCouponMessage(
          knownCouponMessage(
            typeof data.code === "string" ? data.code : "",
            text,
            data,
          ) ?? text("Could not apply that code.", "تعذّر تطبيق هذا الرمز."),
        );
        return;
      }
      setAppliedCoupon(quote);
      setCouponMessage("");
    } catch {
      setCouponMessage(
        text("Could not apply that code.", "تعذّر تطبيق هذا الرمز."),
      );
    } finally {
      setCouponBusy(false);
    }
  }

  async function place() {
    if (busy) return;
    const plateValue = plate.trim();
    if (!branch) {
      setError(
        text("No staff-enabled branch.", "لا يوجد فرع مفعّل لطلب الموظفين."),
      );
      return;
    }
    if (!plateValue) {
      setError(text("Enter a plate.", "أدخل رقم اللوحة."));
      return;
    }
    if (!lines.length) {
      setError(text("Add at least one item.", "أضف صنفاً واحداً على الأقل."));
      return;
    }
    // Phone is optional; when given it must be a Qatar mobile (8 digits, starts 3/5/6/7).
    if (phone && !/^[3567]\d{7}$/.test(phone)) {
      setError(
        text(
          "Enter a valid 8-digit Qatar mobile number, or leave the phone blank.",
          "أدخل رقم جوال قطري صحيح من ٨ أرقام، أو اترك الجوال فارغاً.",
        ),
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const payload = {
        branchId: branch,
        plate: plateValue,
        phone: phone ? `974${phone}` : "",
        instructions: "",
        couponCode: appliedCoupon?.code ?? "",
        lines: lines.map((line) => ({
          dishId: line.dish.id,
          selection: line.selection,
          quantity: line.quantity,
          note: line.note,
          expectedUnitMinor: line.unitMinor,
        })),
      };
      const bodyText = JSON.stringify(payload);
      const held =
        attempt.current?.body === bodyText && attempt.current
          ? attempt.current
          : { body: bodyText, key: newIdempotencyKey() };
      attempt.current = held;
      try {
        writeStaffPunchCart(
          branch,
          {
            lines: lines.map((line) => ({
              key: line.key,
              dishId: line.dish.id,
              selection: line.selection,
              quantity: line.quantity,
              note: line.note,
              unitMinor: line.unitMinor,
            })),
            plate,
            phone,
            couponCode: appliedCoupon?.code ?? couponDraft,
            attempt: held,
          },
          localStorage,
        );
      } catch {
        /* Optional persistence. */
      }
      const response = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: held.key }),
      });
      const body = (await response.json()) as {
        id?: string;
        orderNumber?: number;
        code?: string;
      };
      if (!response.ok || !body.id || !Number.isSafeInteger(body.orderNumber)) {
        // CONFLICT = same key, different body — drop the held key so staff can retry cleanly.
        // Keep the key on network/5xx paths (catch below) so a lost response still dedupes.
        if (body.code === "CONFLICT") {
          attempt.current = null;
          try {
            writeStaffPunchCart(
              branch,
              {
                lines: lines.map((line) => ({
                  key: line.key,
                  dishId: line.dish.id,
                  selection: line.selection,
                  quantity: line.quantity,
                  note: line.note,
                  unitMinor: line.unitMinor,
                })),
                plate,
                phone,
                couponCode: appliedCoupon?.code ?? couponDraft,
                attempt: null,
              },
              localStorage,
            );
          } catch {
            /* Optional persistence. */
          }
        }
        setPlaced(null);
        setError(
          body.code === "CLOSED"
            ? text(
                "Branch is outside staff hours.",
                "الفرع خارج ساعات عمل الموظفين.",
              )
            : body.code === "BRANCH_UNAVAILABLE"
              ? text(
                  "Staff ordering is off for this branch.",
                  "طلب الموظفين غير مفعّل لهذا الفرع.",
                )
              : body.code === "CONFLICT"
                ? text(
                    "This punch already changed. Check live orders, then try again.",
                    "تغيّر هذا الطلب مسبقاً. راجع الطلبات المباشرة ثم أعد المحاولة.",
                  )
                : (knownCouponMessage(body.code ?? "", text) ??
                  text("Could not place the order.", "تعذّر إرسال الطلب.")),
        );
        return;
      }
      attempt.current = null;
      try {
        clearStaffPunchCart(branch, localStorage);
      } catch {
        /* Optional persistence. */
      }
      setLines([]);
      setPlate("");
      setPhone("");
      setCouponDraft("");
      setAppliedCoupon(null);
      setCouponMessage("");
      setError("");
      setPlaced({ orderNumber: body.orderNumber!, plate: plateValue });
      setPrintFailedId(null);
      const printed = await autoPrintStaffOrder(body.id);
      if (printed === "failed") setPrintFailedId(body.id);
    } catch {
      // Keep attempt.current so a lost response / network retry reuses the same key.
      setPlaced(null);
      setError(text("Could not place the order.", "تعذّر إرسال الطلب."));
    } finally {
      setBusy(false);
    }
  }

  if (!branches.length) {
    return (
      <section className="staff-punch" dir={ar ? "rtl" : "ltr"}>
        <div className="ops-empty-panel">
          <h2>{text("Staff ordering is off", "طلب الموظفين غير مفعّل")}</h2>
          <p>
            {text(
              "Enable staff ordering for a branch under Branches.",
              "فعّل طلب الموظفين لفرع من صفحة الفروع.",
            )}
          </p>
        </div>
      </section>
    );
  }

  const sheetTotal = pick
    ? Math.round(
        units.reduce((sum, item) => sum + unitPrice(pick, item), 0) * 100,
      )
    : 0;
  const sheetReady = pick
    ? units.every((item) => isSelectionComplete(pick, item))
    : false;
  const groups = pick ? choiceGroups(pick, sel, lang) : [];

  return (
    <section className="staff-punch" dir={ar ? "rtl" : "ltr"} aria-busy={busy}>
      <header className="staff-punch-bar">
        {!branchId && (
          <label className="ops-control-field staff-punch-branch">
            <OpsIcon name="branches" size={16} />
            <select
              aria-label={text("Branch", "الفرع")}
              value={branch}
              disabled={busy}
              onChange={(e) => setBranch(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {ar ? b.nameAr : b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="ops-control-field staff-punch-search">
          <OpsIcon name="search" size={16} />
          <input
            type="search"
            value={query}
            disabled={busy}
            maxLength={80}
            placeholder={text("Search menu…", "ابحث في القائمة…")}
            aria-label={text("Search menu", "البحث في القائمة")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="ops-quiet-button staff-punch-autoprint"
          aria-pressed={autoPrint}
          onClick={toggleAutoPrint}
        >
          {text("Auto-print on this device", "طباعة تلقائية على هذا الجهاز")}
        </button>
      </header>

      <div
        className="staff-punch-cats"
        role="tablist"
        aria-label={text("Categories", "التصنيفات")}
      >
        <button
          type="button"
          role="tab"
          aria-selected={!categoryId}
          disabled={busy}
          onClick={() => setCategoryId("")}
        >
          {text("All", "الكل")}
        </button>
        {categories.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={categoryId === c.id}
            disabled={busy}
            onClick={() => setCategoryId(c.id)}
          >
            {ar ? c.nameAr : c.name}
          </button>
        ))}
      </div>

      <div className="staff-punch-layout">
        <div className="staff-punch-catalog">
          {filtered.map((dish) => {
            const name = ar ? dish.nameAr || dish.name : dish.name;
            const price = formatMinor(
              Math.round(unitPrice(dish, defaultSelection(dish)) * 100),
              lang,
            );
            return (
              <button
                key={dish.id}
                type="button"
                className="staff-punch-dish"
                disabled={busy}
                onClick={() => punchDish(dish)}
              >
                <span className="staff-punch-dish-name">{name}</span>
                <span className="staff-punch-dish-price" dir="ltr">
                  {price}
                </span>
              </button>
            );
          })}
          {!filtered.length && (
            <p className="ops-inline-message">
              {text("No items match.", "لا توجد أصناف مطابقة.")}
            </p>
          )}
        </div>

        <aside className={`staff-punch-cart${placed ? " is-sent" : ""}`}>
          <h2>{text("Order", "الطلب")}</h2>
          <ul className="staff-punch-lines">
            {lines.map((line) => {
              const choices = selectionLabel(
                line.dish,
                line.selection,
                lang,
                t,
              );
              return (
                <li key={line.key}>
                  <button
                    type="button"
                    className="staff-punch-line-edit"
                    disabled={busy}
                    onClick={() => editLine(line)}
                  >
                    <strong>
                      {ar ? line.dish.nameAr || line.dish.name : line.dish.name}
                    </strong>
                    {choices && <small>{choices}</small>}
                    {line.note && <small>{line.note}</small>}
                  </button>
                  <div className="staff-punch-line-actions">
                    <span dir="ltr">
                      {formatMinor(line.unitMinor * line.quantity, lang)}
                    </span>
                    <div className="staff-punch-stepper">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => bumpLine(line.key, -1)}
                        aria-label={text("Decrease", "إنقاص")}
                      >
                        −
                      </button>
                      <span>{line.quantity}</span>
                      <button
                        type="button"
                        disabled={busy || line.quantity >= 20}
                        onClick={() => bumpLine(line.key, 1)}
                        aria-label={text("Increase", "زيادة")}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
            {!lines.length && !placed && (
              <li className="staff-punch-empty">
                {text("Tap items to add them.", "اضغط على الأصناف لإضافتها.")}
              </li>
            )}
            {!lines.length && placed && (
              <li className="staff-punch-empty">
                {text("Ready for the next car.", "جاهز للسيارة التالية.")}
              </li>
            )}
          </ul>
          <div className="staff-punch-totals">
            {appliedCoupon && (
              <>
                <div className="staff-punch-subtotal">
                  <span>{text("Subtotal", "المجموع الفرعي")}</span>
                  <span dir="ltr">{formatMinor(totalMinor, lang)}</span>
                </div>
                <div className="staff-punch-discount">
                  <span>
                    {text(
                      `Coupon (${appliedCoupon.code})`,
                      `قسيمة (${appliedCoupon.code})`,
                    )}
                  </span>
                  <span dir="ltr">
                    −{formatMinor(appliedCoupon.discountMinor, lang)}
                  </span>
                </div>
              </>
            )}
            <div className="staff-punch-total">
              <span>{text("Total", "الإجمالي")}</span>
              <strong dir="ltr">
                {formatMinor(
                  appliedCoupon ? appliedCoupon.totalMinor : totalMinor,
                  lang,
                )}
              </strong>
            </div>
          </div>
          <label
            className={`staff-punch-plate${lines.length > 0 && !plate.trim() ? " is-needed" : ""}`}
          >
            {text("Plate", "اللوحة")}
            <input
              value={plate}
              disabled={busy || Boolean(placed)}
              maxLength={32}
              autoCapitalize="characters"
              autoComplete="off"
              placeholder={text("Car plate", "رقم اللوحة")}
              aria-invalid={lines.length > 0 && !plate.trim()}
              onChange={(e) => {
                setPlaced(null);
                setPlate(e.target.value);
              }}
            />
          </label>
          <label className="staff-punch-phone">
            {text("Phone (optional, +974)", "الجوال (اختياري، +974)")}
            <input
              value={phone}
              disabled={busy || Boolean(placed)}
              type="tel"
              inputMode="numeric"
              dir="ltr"
              maxLength={8}
              autoComplete="off"
              placeholder={text("5X XXX XXX", "5X XXX XXX")}
              aria-label={text(
                "Customer phone, optional",
                "جوال العميل، اختياري",
              )}
              onChange={(e) => {
                setPlaced(null);
                setPhone(
                  e.target.value
                    .replace(/\D/g, "")
                    .replace(/^974/, "")
                    .slice(0, 8),
                );
              }}
            />
          </label>
          {appliedCoupon ? (
            <div className="staff-punch-coupon is-applied" role="status">
              <label>
                {text("Coupon code (optional)", "رمز القسيمة (اختياري)")}
                <div className="staff-punch-coupon-applied-box">
                  <span>
                    <bdi dir="ltr">{appliedCoupon.code}</bdi> (
                    <span dir="ltr">
                      −{formatMinor(appliedCoupon.discountMinor, lang)}
                    </span>
                    )
                  </span>
                  <button
                    type="button"
                    disabled={busy || Boolean(placed)}
                    onClick={() => {
                      setCouponDraft(appliedCoupon.code);
                      setAppliedCoupon(null);
                      setCouponMessage("");
                    }}
                  >
                    {text("Remove", "إزالة")}
                  </button>
                </div>
              </label>
            </div>
          ) : (
            <div className="staff-punch-coupon">
              <label>
                {text("Coupon code (optional)", "رمز القسيمة (اختياري)")}
                <span className="staff-punch-coupon-entry">
                  <input
                    value={couponDraft}
                    disabled={busy || couponBusy || Boolean(placed)}
                    maxLength={32}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder={text("Coupon code", "رمز القسيمة")}
                    aria-invalid={Boolean(couponMessage)}
                    aria-describedby={
                      couponMessage ? "staff-punch-coupon-error" : undefined
                    }
                    onChange={(e) => {
                      setCouponDraft(e.target.value);
                      setCouponMessage("");
                    }}
                  />
                  <button
                    type="button"
                    disabled={
                      busy ||
                      couponBusy ||
                      Boolean(placed) ||
                      !couponDraft.trim() ||
                      !totalMinor
                    }
                    onClick={() => void applyCoupon()}
                  >
                    {couponBusy
                      ? text("Checking…", "جارٍ التحقق…")
                      : text("Apply", "تطبيق")}
                  </button>
                </span>
              </label>
              {couponMessage && (
                <p
                  id="staff-punch-coupon-error"
                  role="alert"
                  className="staff-error"
                >
                  {couponMessage}
                </p>
              )}
            </div>
          )}
          {error && !pick && (
            <p role="alert" className="staff-error">
              {error}
            </p>
          )}
          {printFailedId && (
            <p role="alert" className="staff-error">
              {text(
                "Could not print the kitchen ticket.",
                "تعذّرت طباعة تذكرة المطبخ.",
              )}{" "}
              <button
                type="button"
                disabled={printRetrying}
                onClick={() => {
                  setPrintRetrying(true);
                  void autoPrintStaffOrder(printFailedId)
                    .then((result) => {
                      if (result !== "failed") setPrintFailedId(null);
                    })
                    .finally(() => setPrintRetrying(false));
                }}
              >
                {text("Retry print", "إعادة الطباعة")}
              </button>
            </p>
          )}
          {lines.length > 0 && !plate.trim() && !error && (
            <p className="staff-punch-need" role="status">
              {text(
                "Enter a plate to place the order.",
                "أدخل رقم اللوحة لإرسال الطلب.",
              )}
            </p>
          )}
          {placed ? (
            <p
              className="staff-punch-place is-sent"
              role="status"
              aria-live="assertive"
            >
              <strong>{text("Sent to kitchen", "أُرسل للمطبخ")}</strong>
              <span dir="ltr">
                #{formatOrderNumber(placed.orderNumber)} - {placed.plate}
              </span>
            </p>
          ) : (
            <button
              type="button"
              className="primary staff-punch-place"
              disabled={busy || !lines.length || !plate.trim()}
              onClick={() => void place()}
            >
              {busy
                ? text("Sending…", "جارٍ الإرسال…")
                : text("Place order", "إرسال الطلب")}
            </button>
          )}
        </aside>
      </div>

      {pick && (
        <div
          className="staff-punch-sheet"
          role="dialog"
          aria-modal="true"
          aria-label={ar ? pick.nameAr : pick.name}
        >
          <div className="staff-punch-sheet-card">
            <header>
              <div>
                <h3>{ar ? pick.nameAr || pick.name : pick.name}</h3>
                <p className="staff-punch-sheet-price" dir="ltr">
                  {formatMinor(sheetTotal, lang)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPick(null);
                  setEditKey(null);
                }}
              >
                {text("Close", "إغلاق")}
              </button>
            </header>

            {units.length > 1 && (
              <div className="staff-punch-units">
                <p>{text("Customize each", "خصّص كل قطعة")}</p>
                <div role="tablist" aria-label={text("Items", "القطع")}>
                  {units.map((item, index) => {
                    const on = index === activeUnit;
                    const done = isSelectionComplete(pick, item);
                    return (
                      <button
                        key={index}
                        type="button"
                        role="tab"
                        aria-selected={on}
                        className={`staff-punch-unit${on ? " is-on" : ""}${done ? "" : " is-warn"}`}
                        onClick={() => setActiveUnit(index)}
                      >
                        {index + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {groups.map((group) => (
              <div key={group.key} className="staff-punch-options">
                <p>
                  {group.label}
                  {group.selectMany
                    ? ` (${text("select 1+", "اختر ١ أو أكثر")})`
                    : ""}
                  {units.length > 1 ? ` #${activeUnit + 1}` : ""}
                </p>
                <div
                  className="staff-punch-opts"
                  role={group.multi ? "group" : "radiogroup"}
                  aria-label={group.label}
                >
                  {group.options.map((option) => {
                    const on = isOptionSelected(sel, group.key, option.value);
                    return (
                      <button
                        type="button"
                        key={option.value}
                        role={group.multi ? "checkbox" : "radio"}
                        aria-checked={on}
                        className={`staff-punch-opt${on ? " is-on" : ""}`}
                        onClick={() =>
                          setShown(
                            withChoice(pick, sel, group.key, option.value),
                          )
                        }
                      >
                        <span>{option.label}</span>
                        {option.priceQar != null && option.priceQar > 0 && (
                          <em dir="ltr">+{option.priceQar}</em>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            <label className="staff-punch-note">
              {units.length > 1
                ? text(
                    `Note for item ${activeUnit + 1}`,
                    `ملاحظة للقطعة ${activeUnit + 1}`,
                  )
                : text("Note", "ملاحظة")}
              <input
                value={notes[activeUnit] ?? ""}
                maxLength={400}
                onChange={(e) => {
                  const value = e.target.value;
                  setNotes((prev) =>
                    prev.map((note, index) =>
                      index === activeUnit ? value : note,
                    ),
                  );
                }}
              />
            </label>

            {error && (
              <p role="alert" className="staff-error">
                {error}
              </p>
            )}

            <div className="staff-punch-sheet-foot">
              <div className="staff-punch-stepper">
                <button
                  type="button"
                  disabled={units.length <= 1}
                  onClick={() => changeQty(units.length - 1)}
                  aria-label={text("Decrease", "إنقاص")}
                >
                  −
                </button>
                <span>{units.length}</span>
                <button
                  type="button"
                  onClick={() => changeQty(units.length + 1)}
                  aria-label={text("Increase", "زيادة")}
                >
                  +
                </button>
              </div>
              <button
                type="button"
                className="primary"
                disabled={!sheetReady}
                onClick={addLine}
              >
                <span>
                  {editKey ? text("Save", "حفظ") : text("Add", "إضافة")}
                </span>
                <span dir="ltr">{formatMinor(sheetTotal, lang)}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
