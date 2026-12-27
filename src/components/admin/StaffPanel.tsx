"use client";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { configuredBranches, type BranchId } from "@/branches/branches";
import type { MenuData } from "@/cms/schema";
import { useLocale } from "@/i18n/locale";
import { useModal } from "./Fields";
import { useNotify } from "./Notices";

type StaffRow = {
  id: string;
  username: string;
  role: string;
  branchId: string | null;
  branchIds?: string[];
  disabled: boolean;
};
type StaffRole = "admin" | "branch_staff";

function rowBranches(row: StaffRow): string[] {
  if (row.branchIds?.length) return row.branchIds;
  return row.branchId ? [row.branchId] : [];
}

export function StaffPanel({
  menu,
  creating,
  onCreating,
}: {
  menu: MenuData;
  creating: boolean;
  onCreating: (open: boolean) => void;
}) {
  const { lang } = useLocale();
  const branches = configuredBranches(menu.branches);
  const defaultBranch: BranchId = branches[0]?.slug ?? "down-town";
  const text = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const notify = useNotify();
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [error, setError] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<StaffRole>("branch_staff");
  const [branchIds, setBranchIds] = useState<BranchId[]>([defaultBranch]);
  const [editing, setEditing] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<StaffRole>("branch_staff");
  const [editBranches, setEditBranches] = useState<BranchId[]>([defaultBranch]);
  const [resetting, setResetting] = useState<string | null>(null);
  const [nextPassword, setNextPassword] = useState("");
  const [pinning, setPinning] = useState<string | null>(null);
  const [nextPin, setNextPin] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch("/api/admin/staff", { cache: "no-store" });
    if (!response.ok) throw new Error("load");
    setRows(await response.json());
  }
  useEffect(() => {
    let live = true;
    fetch("/api/admin/staff", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("load");
        const body = (await response.json()) as StaffRow[];
        if (live) setRows(body);
      })
      .catch(() => {
        if (live) setError("load");
      });
    return () => {
      live = false;
    };
  }, []);

  function toggleBranch(current: BranchId[], slug: BranchId, on: boolean) {
    return on
      ? current.includes(slug)
        ? current
        : [...current, slug]
      : current.filter((id) => id !== slug);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (role === "branch_staff" && branchIds.length === 0) {
      setError("branches");
      return;
    }
    setBusy(true);
    setError("");
    const nextUsername = username.trim();
    try {
      const response = await fetch("/api/admin/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: nextUsername,
          password,
          role,
          branchIds: role === "admin" ? [] : branchIds,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(body.code === "CONFLICT" ? "conflict" : "save");
        return;
      }
      setUsername("");
      setPassword("");
      setRole("branch_staff");
      setBranchIds([defaultBranch]);
      onCreating(false);
      notify({ tone: "ok", text: text("User added", "تمت إضافة المستخدم") });
      await load();
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  async function change(id: string, body: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/staff/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(
          body.code === "CANNOT_DISABLE_SELF"
            ? "cannot-disable-self"
            : body.code === "LAST_ACTIVE_ADMIN"
              ? "last-active-admin"
              : "save",
        );
        return false;
      }
      notify({ tone: "ok", text: text("User updated", "تم تحديث المستخدم") });
      await load();
      return true;
    } catch {
      setError("save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const branchName = (id: string) => {
    const branch = branches.find((item) => item.slug === id);
    return branch ? (lang === "ar" ? branch.nameAr : branch.name) : id;
  };
  const branchNames = (ids: string[]) => {
    if (!ids.length) return text("All branches", "كل الفروع");
    return ids.map(branchName).join(", ");
  };
  const message =
    error === "conflict"
      ? text("That username is already in use.", "اسم المستخدم مستخدم بالفعل.")
      : error === "load"
        ? text("Could not load staff.", "تعذّر تحميل الموظفين.")
        : error === "branches"
          ? text("Select at least one branch.", "اختر فرعاً واحداً على الأقل.")
          : error === "cannot-disable-self"
            ? text(
                "You are signed in with this account. You cannot disable it.",
                "أنت مسجّل الدخول بهذا الحساب. لا يمكنك إيقافه.",
              )
            : error === "last-active-admin"
              ? text(
                  "There must be at least one active admin account. The last active admin cannot be disabled.",
                  "يجب أن يكون هناك حساب مدير نشط واحد على الأقل. لا يمكن إيقاف آخر مدير نشط.",
                )
              : text("Could not update staff.", "تعذّر تحديث الموظفين.");
  const editingRow = rows.find((row) => row.id === editing) ?? null;
  const resettingRow = rows.find((row) => row.id === resetting) ?? null;
  const pinningRow = rows.find((row) => row.id === pinning) ?? null;

  const closeLabel = text("Close", "إغلاق");
  const branchFieldset = (
    selected: BranchId[],
    onToggle: (slug: BranchId, on: boolean) => void,
  ) => (
    <fieldset className="admin-fieldset">
      <legend>{text("Branches", "الفروع")}</legend>
      {branches.map((branch) => (
        <label className="check" key={branch.slug}>
          <input
            type="checkbox"
            checked={selected.includes(branch.slug)}
            onChange={(event) => onToggle(branch.slug, event.target.checked)}
          />
          {lang === "ar" ? branch.nameAr : branch.name}
        </label>
      ))}
    </fieldset>
  );

  return (
    <>
      {error && !creating && !editing && !resetting && (
        <p role="alert" className="staff-error">
          {message}
        </p>
      )}
      <section className="users-list" aria-labelledby="staff-heading">
        <h2 id="staff-heading">{text("Staff", "الموظفون")}</h2>
        <table>
          <thead>
            <tr>
              <th>{text("Username", "اسم المستخدم")}</th>
              <th>{text("Role", "الدور")}</th>
              <th>{text("Branch", "الفرع")}</th>
              <th>{text("Access", "الوصول")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} data-disabled={row.disabled || undefined}>
                <td>{row.username}</td>
                <td>
                  {row.role === "admin"
                    ? text("Admin", "مدير")
                    : text("Branch staff", "موظف الفرع")}
                </td>
                <td>
                  {row.role === "admin"
                    ? text("All branches", "كل الفروع")
                    : branchNames(rowBranches(row))}
                </td>
                <td className="users-access">
                  <button
                    type="button"
                    className={row.disabled ? undefined : "danger"}
                    disabled={busy}
                    onClick={() =>
                      void change(row.id, { disabled: !row.disabled })
                    }
                  >
                    {row.disabled
                      ? text("Enable", "تفعيل")
                      : text("Disable", "إيقاف")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setResetting(null);
                      setEditing(row.id);
                      setEditRole(
                        row.role === "admin" ? "admin" : "branch_staff",
                      );
                      const assigned = rowBranches(row).filter(
                        (id): id is BranchId =>
                          branches.some((branch) => branch.slug === id),
                      );
                      setEditBranches(
                        assigned.length ? assigned : [defaultBranch],
                      );
                    }}
                  >
                    {text("Change role", "تغيير الدور")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setEditing(null);
                      setResetting(row.id);
                      setNextPassword("");
                    }}
                  >
                    {text("Reset password", "إعادة تعيين كلمة المرور")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setEditing(null);
                      setResetting(null);
                      setPinning(row.id);
                      setNextPin("");
                    }}
                  >
                    {text("Set cashier PIN", "تعيين رمز أمين الصندوق")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {creating && (
          <UserDialog
            title={text("Create new user", "إنشاء مستخدم جديد")}
            closeLabel={closeLabel}
            busy={busy}
            submitLabel={text("Create user", "إنشاء المستخدم")}
            error={error ? message : ""}
            onClose={() => {
              setError("");
              onCreating(false);
            }}
            onSubmit={(event) => void create(event)}
          >
            <label>
              {text("Username", "اسم المستخدم")}
              <input
                name="username"
                value={username}
                autoComplete="off"
                onChange={(event) => setUsername(event.target.value)}
                required
              />
            </label>
            <label>
              {text("Password", "كلمة المرور")}
              <input
                name="password"
                type="password"
                value={password}
                minLength={8}
                autoComplete="new-password"
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <label>
              {text("Role", "الدور")}
              <select
                name="role"
                value={role}
                onChange={(event) => setRole(event.target.value as StaffRole)}
              >
                <option value="branch_staff">
                  {text("Branch staff", "موظف الفرع")}
                </option>
                <option value="admin">{text("Admin", "مدير")}</option>
              </select>
            </label>
            {role === "branch_staff" &&
              branchFieldset(branchIds, (slug, on) =>
                setBranchIds((current) => toggleBranch(current, slug, on)),
              )}
          </UserDialog>
        )}
        {editingRow && (
          <UserDialog
            title={text("Change role", "تغيير الدور")}
            closeLabel={closeLabel}
            busy={busy}
            submitLabel={text("Save", "حفظ")}
            error={error ? message : ""}
            onClose={() => {
              setError("");
              setEditing(null);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (editRole === "branch_staff" && editBranches.length === 0) {
                setError("branches");
                return;
              }
              void change(editingRow.id, {
                role: editRole,
                branchIds: editRole === "admin" ? [] : editBranches,
              }).then((ok) => {
                if (ok) setEditing(null);
              });
            }}
          >
            <label>
              {text("Role", "الدور")}
              <select
                name="role"
                aria-label={text("Change role", "تغيير الدور")}
                value={editRole}
                onChange={(event) =>
                  setEditRole(event.target.value as StaffRole)
                }
              >
                <option value="branch_staff">
                  {text("Branch staff", "موظف الفرع")}
                </option>
                <option value="admin">{text("Admin", "مدير")}</option>
              </select>
            </label>
            {editRole === "branch_staff" &&
              branchFieldset(editBranches, (slug, on) =>
                setEditBranches((current) => toggleBranch(current, slug, on)),
              )}
          </UserDialog>
        )}
        {resettingRow && (
          <UserDialog
            title={text("Reset password", "إعادة تعيين كلمة المرور")}
            closeLabel={closeLabel}
            busy={busy}
            submitLabel={text("Save", "حفظ")}
            error={error ? message : ""}
            onClose={() => {
              setError("");
              setResetting(null);
              setNextPassword("");
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const passwordValue = String(
                data.get("password") ?? nextPassword,
              );
              void change(resettingRow.id, { password: passwordValue }).then(
                (ok) => {
                  if (!ok) return;
                  setResetting(null);
                  setNextPassword("");
                },
              );
            }}
          >
            <label>
              {text("New password", "كلمة المرور الجديدة")}
              <input
                name="password"
                type="password"
                aria-label={text("New password", "كلمة المرور الجديدة")}
                minLength={8}
                autoComplete="new-password"
                value={nextPassword}
                onChange={(event) => setNextPassword(event.target.value)}
                required
              />
            </label>
          </UserDialog>
        )}
        {pinningRow && (
          <UserDialog
            title={text("Set cashier PIN", "تعيين رمز أمين الصندوق")}
            closeLabel={closeLabel}
            busy={busy}
            submitLabel={text("Save", "حفظ")}
            error={error ? message : ""}
            onClose={() => {
              setError("");
              setPinning(null);
              setNextPin("");
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (!/^[0-9]{4}$/.test(nextPin) || busy) return;
              setBusy(true);
              void fetch(`/api/admin/staff/${pinningRow.id}/pin`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ pin: nextPin }),
              })
                .then(async (response) => {
                  if (!response.ok) {
                    setError("save");
                    return;
                  }
                  notify({
                    tone: "ok",
                    text: text("Cashier PIN saved", "تم حفظ رمز أمين الصندوق"),
                  });
                  setPinning(null);
                  setNextPin("");
                })
                .catch(() => setError("save"))
                .finally(() => setBusy(false));
            }}
          >
            <label>
              {text("4-digit cashier PIN", "رمز أمين الصندوق من ٤ أرقام")}
              <input
                name="pin"
                type="password"
                inputMode="numeric"
                aria-label={text(
                  "4-digit cashier PIN",
                  "رمز أمين الصندوق من ٤ أرقام",
                )}
                maxLength={4}
                autoComplete="off"
                value={nextPin}
                onChange={(event) =>
                  setNextPin(event.target.value.replace(/\D/g, "").slice(0, 4))
                }
                required
              />
            </label>
          </UserDialog>
        )}
      </section>
    </>
  );
}

function UserDialog({
  title,
  closeLabel,
  busy,
  submitLabel,
  error,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  closeLabel: string;
  busy: boolean;
  submitLabel: string;
  error: string;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  return (
    <dialog
      ref={ref}
      className="users-dialog"
      aria-labelledby="user-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <form onSubmit={onSubmit}>
        <header className="admin-dialog-head">
          <h2 id="user-dialog-title">{title}</h2>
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
