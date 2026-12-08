"use client";
import { useState } from "react";
import { findBranch, type BranchId } from "@/branches/branches";
import { useLocale } from "@/i18n/locale";
import { useNotify } from "./Notices";

export function SelectBranch({ branches }: { branches: readonly BranchId[] }) {
  const { lang } = useLocale();
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<BranchId | "">(branches.length === 1 ? branches[0] : "");
  const notify = useNotify();

  return (
    <div className="admin-login">
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!selected || busy) return;
          setBusy(true);
          try {
            const response = await fetch("/api/admin/session/branch", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ branchId: selected }),
            });
            if (!response.ok) {
              const body = await response.json().catch(() => ({})) as { code?: string; error?: string };
              throw new Error(body.error ?? text("Could not select branch", "تعذّر اختيار الفرع"));
            }
            window.location.assign("/admin");
          } catch (error) {
            notify({
              tone: "error",
              text: error instanceof Error ? error.message : text("Could not select branch", "تعذّر اختيار الفرع"),
            });
            setBusy(false);
          }
        }}
      >
        <h1>{text("Select your branch", "اختر فرعك")}</h1>
        <p className="admin-hint">{text("Choose where you are working today. This stays until you sign out.", "اختر الفرع الذي تعمل فيه اليوم. يبقى الاختيار حتى تسجّل الخروج.")}</p>
        <fieldset className="admin-fieldset">
          <legend>{text("Working branch", "فرع العمل")}</legend>
          {branches.map((slug) => {
            const branch = findBranch(slug);
            const label = branch ? (lang === "ar" ? branch.nameAr : branch.name) : slug;
            return (
              <label className="check" key={slug}>
                <input
                  type="radio"
                  name="branchId"
                  value={slug}
                  checked={selected === slug}
                  onChange={() => setSelected(slug)}
                  required
                />
                {label}
              </label>
            );
          })}
        </fieldset>
        <button className="primary" disabled={busy || !selected}>
          {busy ? text("Continuing…", "جاري المتابعة…") : text("Continue", "متابعة")}
        </button>
      </form>
    </div>
  );
}
