"use client";
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n/locale";
import { useNotify } from "./Notices";
import { StatusBadge } from "./StatusBadge";

type PinRow = { branchId: string; name: string; set: boolean };

function pinErrorMessage(
  code: string,
  text: (en: string, ar: string) => string,
) {
  if (code === "INVALID")
    return text("Use exactly 4 digits.", "استخدم 4 أرقام بالضبط.");
  if (code === "RATE_LIMIT")
    return text(
      "Too many attempts, try again later.",
      "محاولات كثيرة، حاول لاحقاً.",
    );
  if (code === "load")
    return text("Could not load supervisor PINs.", "تعذّر تحميل رموز المشرف.");
  return text("Could not save the PIN.", "تعذّر حفظ الرمز.");
}

/**
 * Admin-only. One 4-digit PIN per branch; staff enter it to approve sensitive
 * actions (discount, cancel, removals/qty reductions on an accepted or paid
 * order, seeing all branches, menu editing, generating a coupon). Adding items
 * does not use this PIN. The PIN is stored hashed and is never shown back, so
 * saving always replaces it.
 */
export function SupervisorPinPanel() {
  const { lang } = useLocale();
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const notify = useNotify();
  const [rows, setRows] = useState<PinRow[]>([]);
  const [pins, setPins] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch("/api/admin/supervisor-pin", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("load");
    const body = (await response.json()) as { pins: PinRow[] };
    setRows(body.pins);
  }

  useEffect(() => {
    let live = true;
    fetch("/api/admin/supervisor-pin", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load");
        const body = (await response.json()) as { pins: PinRow[] };
        if (live) setRows(body.pins);
      })
      .catch(() => {
        if (live) setError("load");
      });
    return () => {
      live = false;
    };
  }, []);

  async function save(branchId: string) {
    if (busy) return;
    const pin = (pins[branchId] ?? "").replace(/\D/g, "").slice(0, 4);
    if (!/^[0-9]{4}$/.test(pin)) {
      setError("INVALID");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/supervisor-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branchId, pin }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          code?: string;
        };
        setError(body.code || "save");
        return;
      }
      setPins((current) => ({ ...current, [branchId]: "" }));
      notify({
        tone: "ok",
        text: text("Supervisor PIN saved", "تم حفظ رمز المشرف"),
      });
      await load();
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <p role="alert" className="staff-error">
          {pinErrorMessage(error, text)}
        </p>
      )}
      <p>
        {text(
          "Staff enter the branch PIN to approve a discount, a cancellation, a removal or quantity reduction on an accepted or paid order, seeing all branches, a menu change, or generating a coupon. Adding items does not need this PIN. Saving replaces the PIN.",
          "يُدخل الموظفون رمز الفرع للموافقة على خصم أو إلغاء أو حذف صنف أو تقليل كمية لطلب معتمَد أو مدفوع أو عرض كل الفروع أو تعديل القائمة أو إنشاء قسيمة. إضافة الأصناف لا تحتاج هذا الرمز. الحفظ يستبدل الرمز.",
        )}
      </p>
      <section
        className="users-list"
        aria-label={text("Supervisor PIN", "رمز المشرف")}
      >
        <table>
          <thead>
            <tr>
              <th>{text("Branch", "الفرع")}</th>
              <th>{text("PIN", "الرمز")}</th>
              <th>{text("New PIN", "رمز جديد")}</th>
              <th>{text("Action", "إجراء")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.branchId}>
                <td>{row.name}</td>
                <td>
                  <StatusBadge status={row.set ? "ready" : "cancelled"}>
                    {row.set
                      ? text("Set", "مضبوط")
                      : text("Not set", "غير مضبوط")}
                  </StatusBadge>
                </td>
                <td>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={4}
                    placeholder="••••"
                    aria-label={text(
                      `New PIN for ${row.name}`,
                      `رمز جديد ل${row.name}`,
                    )}
                    value={pins[row.branchId] ?? ""}
                    onChange={(event) =>
                      setPins((current) => ({
                        ...current,
                        [row.branchId]: event.target.value
                          .replace(/\D/g, "")
                          .slice(0, 4),
                      }))
                    }
                  />
                </td>
                <td className="users-access">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || (pins[row.branchId] ?? "").length !== 4}
                    onClick={() => void save(row.branchId)}
                  >
                    {text("Save PIN", "حفظ الرمز")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
