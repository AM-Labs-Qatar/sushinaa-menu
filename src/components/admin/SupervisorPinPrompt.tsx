"use client";
import { useRef, useState } from "react";
import { useLocale } from "@/i18n/locale";
import { useModal } from "./Fields";
import type { SupervisorPinAction } from "@/ordering/supervisor-actions";

function promptErrorMessage(
  code: string,
  text: (en: string, ar: string) => string,
) {
  if (code === "PIN_INVALID")
    return text("Wrong PIN, try again.", "الرمز خطأ، حاول مجدداً.");
  if (code === "PIN_LOCKED")
    return text(
      "Too many wrong PINs. Try again later.",
      "محاولات خاطئة كثيرة. حاول لاحقاً.",
    );
  if (code === "PIN_NOT_SET")
    return text(
      "No supervisor PIN is set for this branch. Ask an admin.",
      "لا يوجد رمز مشرف لهذا الفرع. اسأل المسؤول.",
    );
  if (code === "RATE_LIMIT")
    return text(
      "Too many attempts, try again later.",
      "محاولات كثيرة، حاول لاحقاً.",
    );
  return text("Could not verify the PIN.", "تعذّر التحقق من الرمز.");
}

/**
 * Asks for the branch supervisor PIN and returns the approval token for the
 * gated action. The token lives only in the caller's state; it is never
 * stored. Staff only: admins never see this prompt, they are the supervisor.
 */
export function SupervisorPinPrompt({
  branchId,
  action,
  orderId,
  title,
  onApproved,
  onClose,
}: {
  branchId: string;
  action: SupervisorPinAction;
  orderId?: string;
  title: string;
  onApproved: (approval: { token: string; expiresAt: number }) => void;
  onClose: () => void;
}) {
  const { lang } = useLocale();
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function verify() {
    if (busy || !/^[0-9]{4}$/.test(pin)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/supervisor-pin/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId,
          pin,
          action,
          ...(orderId ? { orderId } : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        code?: string;
        token?: string;
        expiresAt?: number;
      };
      if (!response.ok || !body.token || typeof body.expiresAt !== "number") {
        setError(body.code || "save");
        return;
      }
      onApproved({ token: body.token, expiresAt: body.expiresAt });
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="users-dialog"
      aria-labelledby="supervisor-pin-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void verify();
        }}
      >
        <header className="admin-dialog-head">
          <h2 id="supervisor-pin-title">{title}</h2>
          <button type="button" disabled={busy} onClick={onClose}>
            {text("Close", "إغلاق")}
          </button>
        </header>
        <div className="admin-dialog-body">
          {error && (
            <p role="alert" className="staff-error">
              {promptErrorMessage(error, text)}
            </p>
          )}
          <p>
            {text(
              "Enter the supervisor PIN for this branch.",
              "أدخل رمز المشرف لهذا الفرع.",
            )}
          </p>
          <label className="staff-tender-reason">
            {text("Supervisor PIN", "رمز المشرف")}
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              placeholder="••••"
              autoFocus
              value={pin}
              disabled={busy}
              onChange={(event) =>
                setPin(event.target.value.replace(/\D/g, "").slice(0, 4))
              }
            />
          </label>
        </div>
        <footer className="admin-dialog-foot">
          <button
            className="primary"
            type="submit"
            disabled={busy || pin.length !== 4}
          >
            {text("Approve", "موافقة")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
