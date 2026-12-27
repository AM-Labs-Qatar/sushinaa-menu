import { cookies } from "next/headers";
import { db, initDb } from "@/cms/db";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { hashPassword, verifyPassword } from "@/cms/passwords";
import { tokenHash, type StaffPrincipal } from "@/cms/auth";
import { assignedBranches } from "@/cms/staff-branches";
import { OrderError } from "@/ordering/errors";
import type { BranchId } from "@/branches/branches";

/** Per-account PIN lockout, same table and window as the supervisor PIN: 5 failures per 15 minutes. */
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_FAILURE_LIMIT = 5;

function pinAttemptKey(username: string): string {
  return `cashier-pin:${username}`;
}

async function recordPinFailure(username: string, now: number): Promise<void> {
  await db.batch(
    [
      {
        sql: "DELETE FROM login_attempts WHERE started<=?",
        args: [now - PIN_WINDOW_MS],
      },
      {
        sql: "INSERT INTO login_attempts(key,failures,started) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET failures=failures+1",
        args: [pinAttemptKey(username), now],
      },
    ],
    "write",
  );
}

export function isCashierPin(pin: string): boolean {
  return /^[0-9]{4}$/.test(pin);
}

export async function setCashierPin(
  actor: StaffPrincipal,
  userId: string,
  pin: string,
  ctx: AuditContext,
): Promise<void> {
  if (actor.role !== "admin") throw new OrderError("FORBIDDEN", 403);
  if (!isCashierPin(pin)) throw new OrderError("INVALID", 400);
  await initDb();
  const pinHash = await hashPassword(pin);
  const updated = await db.execute({
    sql: "UPDATE staff_users SET pin_hash=?, updated_at=? WHERE id=?",
    args: [pinHash, new Date().toISOString(), userId],
  });
  if (updated.rowsAffected !== 1) throw new OrderError("NOT_FOUND", 404);
  await db.execute(
    auditInsert(ctx, {
      action: "user.cashier_pin_set",
      entityType: "user",
      entityId: userId,
      diff: { pin: { from: "set", to: "reset" } },
    }),
  );
}

export async function listCashiers(
  branchId: string | null,
): Promise<{ username: string }[]> {
  await initDb();
  const rows = (
    await db.execute({
      sql: `SELECT id, username, role FROM staff_users WHERE disabled_at IS NULL AND pin_hash IS NOT NULL ORDER BY username`,
    })
  ).rows;
  const out: { username: string }[] = [];
  for (const row of rows) {
    const username = String(row.username);
    if (row.role === "admin") {
      out.push({ username });
      continue;
    }
    const branches = await assignedBranches(String(row.id));
    if (!branchId || branches.includes(branchId as BranchId))
      out.push({ username });
  }
  return out;
}

export async function switchCashier(
  principal: StaffPrincipal,
  username: string,
  pin: string,
  ctx: AuditContext,
  now = Date.now(),
): Promise<{ cashier: string }> {
  if (!isCashierPin(pin)) throw new OrderError("INVALID", 400);
  await initDb();
  const attempts = (
    await db.execute({
      sql: "SELECT failures FROM login_attempts WHERE key=? AND started>?",
      args: [pinAttemptKey(username), now - PIN_WINDOW_MS],
    })
  ).rows[0];
  if (attempts && Number(attempts.failures) >= PIN_FAILURE_LIMIT)
    throw new OrderError("PIN_LOCKED", 429);
  const row = (
    await db.execute({
      sql: "SELECT id, username, pin_hash, disabled_at, role FROM staff_users WHERE username=?",
      args: [username],
    })
  ).rows[0];
  if (
    !row ||
    row.disabled_at ||
    typeof row.pin_hash !== "string" ||
    !row.pin_hash
  ) {
    await verifyPassword(pin, "scrypt$00$00");
    await recordPinFailure(username, now);
    throw new OrderError("FORBIDDEN", 403);
  }
  if (!(await verifyPassword(pin, String(row.pin_hash)))) {
    await recordPinFailure(username, now);
    throw new OrderError("FORBIDDEN", 403);
  }
  if (row.role !== "admin") {
    const branches = await assignedBranches(String(row.id));
    if (
      principal.branchScope.kind === "branch" &&
      !branches.includes(principal.branchScope.branchId)
    ) {
      throw new OrderError("FORBIDDEN", 403);
    }
  }
  const token = (await cookies()).get("sushinaa-admin")?.value;
  if (!token) throw new OrderError("UNAUTHENTICATED", 401);
  const updated = await db.execute({
    sql: "UPDATE staff_sessions SET active_cashier=? WHERE token_hash=? AND expires>?",
    args: [String(row.username), tokenHash(token), Date.now()],
  });
  if (updated.rowsAffected !== 1) throw new OrderError("UNAUTHENTICATED", 401);
  await db.batch(
    [
      {
        sql: "DELETE FROM login_attempts WHERE key=?",
        args: [pinAttemptKey(username)],
      },
      auditInsert(ctx, {
        action: "session.cashier_switched",
        entityType: "session",
        label: String(row.username),
        diff: {
          cashier: {
            from: principal.cashier ?? principal.username,
            to: String(row.username),
          },
        },
      }),
    ],
    "write",
  );
  return { cashier: String(row.username) };
}
