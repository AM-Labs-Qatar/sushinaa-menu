"use client";
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n/locale";
import { OpsIcon } from "./OperationsUI";

export function CashierSwitch() {
  const { lang } = useLocale();
  const text = (en: string, arabic: string) => (lang === "ar" ? arabic : en);
  const [cashier, setCashier] = useState("");
  const [cashiers, setCashiers] = useState<string[]>([]);
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/admin/cashiers", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as {
          cashier?: string;
          cashiers?: { username: string }[];
        };
        if (!live) return;
        setCashier(body.cashier ?? "");
        const names = (body.cashiers ?? []).map((row) => row.username);
        setCashiers(names);
        setUsername(
          body.cashier && names.includes(body.cashier)
            ? body.cashier
            : (names[0] ?? ""),
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  async function switchNow() {
    if (busy || pin.length !== 4 || !username) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/cashier-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, pin }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        cashier?: string;
        code?: string;
      };
      if (!response.ok || !body.cashier) {
        setError(
          body.code === "PIN_LOCKED"
            ? text(
                "Too many wrong PINs. Try again in 15 minutes.",
                "محاولات خاطئة كثيرة. حاول بعد ١٥ دقيقة.",
              )
            : text("Could not switch cashier.", "تعذّر تبديل أمين الصندوق."),
        );
        setPin("");
        return;
      }
      setCashier(body.cashier);
      setPin("");
    } catch {
      setError(text("Could not switch cashier.", "تعذّر تبديل أمين الصندوق."));
    } finally {
      setBusy(false);
    }
  }

  if (!cashiers.length)
    return cashier ? (
      <span className="ops-cashier-current">
        {text("Cashier", "أمين الصندوق")}: {cashier}
      </span>
    ) : null;

  return (
    <form
      className="ops-cashier-switch"
      onSubmit={(event) => {
        event.preventDefault();
        void switchNow();
      }}
    >
      <label className="ops-control-field ops-cashier-select">
        <OpsIcon name="users" size={16} />
        <select
          aria-label={text("Cashier", "أمين الصندوق")}
          value={username}
          disabled={busy}
          onChange={(event) => setUsername(event.target.value)}
        >
          {cashiers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <input
        className="ops-cashier-pin"
        aria-label={text("Cashier PIN", "رمز أمين الصندوق")}
        placeholder={text("PIN", "الرمز")}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={4}
        value={pin}
        disabled={busy}
        onChange={(event) =>
          setPin(event.target.value.replace(/\D/g, "").slice(0, 4))
        }
      />
      <button
        type="submit"
        className="ops-quiet-button"
        disabled={busy || pin.length !== 4}
      >
        {text("Switch", "تبديل")}
      </button>
      {error && (
        <span role="alert" className="staff-error">
          {error}
        </span>
      )}
    </form>
  );
}
