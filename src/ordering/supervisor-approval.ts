import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db, initDb } from "@/cms/db";
import type { DbTransaction } from "@/cms/sql";
import { auditInsert, type AuditContext } from "@/cms/audit";
import { hashPassword, verifyPassword } from "@/cms/passwords";
import { BRANCHES, type BranchId } from "@/branches/branches";
import type { Role } from "@/cms/permissions";
import { OrderError } from "./errors";
import type { BranchScope } from "./scope";
import {
  SUPERVISOR_PIN_ACTIONS,
  type SupervisorPinAction,
} from "./supervisor-actions";

/**
 * Supervisor PIN: one PIN per branch, set by an admin, approving sensitive
 * staff actions. A successful verify issues a short-lived, single-action
 * approval token; the gated route or domain function consumes it. Admins
 * never need a token: admin is the supervisor.
 *
 * PINs are scrypt hashes (same format as staff passwords). Tokens are stored
 * as SHA-256 hashes only, like staff session tokens. PIN failures are counted
 * per branch and address in login_attempts (same table and window as sign-in
 * failures, 5 per 15 minutes); a success clears the count.
 */
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PIN_FAILURE_LIMIT = 5;
const APPROVAL_TTL_MS = 10 * 60 * 1000;

/** Exactly 4 digits. */
export function isSupervisorPin(pin: string): boolean {
  return /^[0-9]{4}$/.test(pin);
}

function pinAttemptKey(branchId: string, ip: string | null): string {
  return `supervisor-pin:${branchId}:${createHash("sha256")
    .update(ip ?? "unknown")
    .digest("hex")}`;
}

async function pinFailures(
  branchId: string,
  ip: string | null,
  now: number,
): Promise<number> {
  const row = (
    await db.execute({
      sql: "SELECT failures FROM login_attempts WHERE key=? AND started>?",
      args: [pinAttemptKey(branchId, ip), now - PIN_WINDOW_MS],
    })
  ).rows[0];
  return row ? Number(row.failures) : 0;
}

export async function setSupervisorPin(
  branchId: string,
  pin: string,
  ctx: AuditContext,
): Promise<void> {
  await initDb();
  const branch = BRANCHES.find((item) => item.slug === branchId);
  if (!branch) throw new OrderError("INVALID", 400);
  if (!isSupervisorPin(pin)) throw new OrderError("INVALID", 400);
  const at = new Date().toISOString();
  const pinHash = await hashPassword(pin);
  await db.batch(
    [
      {
        sql: `INSERT INTO supervisor_pins (branch_id, pin_hash, set_by, set_at, updated_at)
        VALUES (?,?,?,?,?) ON CONFLICT(branch_id) DO UPDATE SET
        pin_hash=excluded.pin_hash, set_by=excluded.set_by, set_at=excluded.set_at, updated_at=excluded.updated_at`,
        args: [branch.slug, pinHash, ctx.actor, at, at],
      },
      auditInsert(ctx, {
        action: "supervisor.pin_set",
        entityType: "branch",
        entityId: branch.slug,
        label: "Supervisor PIN set",
      }),
    ],
    "write",
  );
}

export async function listSupervisorPins(): Promise<
  { branchId: BranchId; name: string; set: boolean }[]
> {
  await initDb();
  const rows = (
    await db.execute({ sql: "SELECT branch_id FROM supervisor_pins" })
  ).rows;
  const set = new Set(rows.map((row) => String(row.branch_id)));
  return BRANCHES.map((branch) => ({
    branchId: branch.slug,
    name: branch.name,
    set: set.has(branch.slug),
  }));
}

export async function verifySupervisorPin(input: {
  branchId: string;
  pin: string;
  action: string;
  orderId?: string;
  ctx: AuditContext;
  ip: string | null;
  now?: number;
}): Promise<{ token: string; expiresAt: number }> {
  await initDb();
  const now = input.now ?? Date.now();
  const branch = BRANCHES.find((item) => item.slug === input.branchId);
  if (!branch) throw new OrderError("INVALID", 400);
  if (!(SUPERVISOR_PIN_ACTIONS as readonly string[]).includes(input.action))
    throw new OrderError("INVALID", 400);
  if ((await pinFailures(branch.slug, input.ip, now)) >= PIN_FAILURE_LIMIT)
    throw new OrderError("PIN_LOCKED", 429);
  const stored = (
    await db.execute({
      sql: "SELECT pin_hash FROM supervisor_pins WHERE branch_id=?",
      args: [branch.slug],
    })
  ).rows[0];
  if (!stored) throw new OrderError("PIN_NOT_SET", 409);
  if (!(await verifyPassword(input.pin, String(stored.pin_hash)))) {
    const key = pinAttemptKey(branch.slug, input.ip);
    await db.batch(
      [
        {
          sql: "DELETE FROM login_attempts WHERE started<=?",
          args: [now - PIN_WINDOW_MS],
        },
        {
          sql: "INSERT INTO login_attempts(key,failures,started) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET failures=failures+1",
          args: [key, now],
        },
        auditInsert(input.ctx, {
          action: "supervisor.pin_failed",
          entityType: "branch",
          entityId: branch.slug,
          label: "Supervisor PIN failed",
          diff: { action: input.action },
        }),
      ],
      "write",
    );
    throw new OrderError("PIN_INVALID", 401);
  }
  const token = randomBytes(24).toString("hex");
  const expiresAt = now + APPROVAL_TTL_MS;
  await db.batch(
    [
      {
        sql: "DELETE FROM login_attempts WHERE key=?",
        args: [pinAttemptKey(branch.slug, input.ip)],
      },
      {
        sql: `INSERT INTO supervisor_approvals
        (id, token_hash, staff_username, action, order_id, branch_id, expires_at, used_at, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        args: [
          randomUUID(),
          createHash("sha256").update(token).digest("hex"),
          input.ctx.actor,
          input.action,
          input.orderId ?? null,
          branch.slug,
          expiresAt,
          null,
          new Date(now).toISOString(),
        ],
      },
      auditInsert(input.ctx, {
        action: "supervisor.approved",
        entityType: "branch",
        entityId: branch.slug,
        label: "Supervisor approval",
        diff: {
          action: input.action,
          ...(input.orderId ? { orderId: input.orderId } : {}),
        },
      }),
    ],
    "write",
  );
  return { token, expiresAt };
}

type ApprovalRow = {
  id: string;
  staff_username: string;
  action: string;
  order_id: string | null;
  branch_id: string;
  expires_at: number;
  used_at: string | null;
};

async function loadApproval(
  token: string,
  executor: Pick<DbTransaction, "execute"> = db,
): Promise<ApprovalRow | null> {
  const row = (
    await executor.execute({
      sql: "SELECT id, staff_username, action, order_id, branch_id, expires_at, used_at FROM supervisor_approvals WHERE token_hash=?",
      args: [createHash("sha256").update(token).digest("hex")],
    })
  ).rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    staff_username: String(row.staff_username),
    action: String(row.action),
    order_id: row.order_id == null ? null : String(row.order_id),
    branch_id: String(row.branch_id),
    expires_at: Number(row.expires_at),
    used_at: row.used_at == null ? null : String(row.used_at),
  };
}

function approvalMatches(
  row: ApprovalRow,
  input: {
    action: string;
    orderId?: string;
    branchId: string;
    actor: string;
    now: number;
  },
): boolean {
  return (
    row.used_at == null &&
    row.expires_at > input.now &&
    row.action === input.action &&
    (row.order_id ?? null) === (input.orderId ?? null) &&
    row.branch_id === input.branchId &&
    row.staff_username === input.actor
  );
}

/**
 * Single-use approval for a gated write. Throws when the token is missing,
 * unknown, used, expired, or bound to a different action, order, branch or
 * staff member. The used-mark is atomic, so two concurrent consumes cannot
 * both succeed.
 */
type ApprovalCheckInput = {
  token?: string;
  action: SupervisorPinAction;
  orderId?: string;
  branchId: string;
  actor: string;
  now?: number;
};

/**
 * Validate a supervisor approval on an active transaction without consuming it.
 * Call markSupervisorApprovalUsedOn only after the conditional write applies,
 * so a 409/conflict never burns the single-use token.
 */
export async function assertSupervisorApprovalOn(
  executor: Pick<DbTransaction, "execute">,
  input: ApprovalCheckInput,
): Promise<string> {
  if (!input.token) throw new OrderError("APPROVAL_REQUIRED", 403);
  const now = input.now ?? Date.now();
  const row = await loadApproval(input.token, executor);
  if (!row || !approvalMatches(row, { ...input, now }))
    throw new OrderError("APPROVAL_INVALID", 403);
  return row.id;
}

/** Consume a previously validated approval inside the same write transaction. */
export async function markSupervisorApprovalUsedOn(
  executor: Pick<DbTransaction, "execute">,
  approvalId: string,
  nowMs: number,
): Promise<void> {
  const result = await executor.execute({
    sql: "UPDATE supervisor_approvals SET used_at=? WHERE id=? AND used_at IS NULL",
    args: [new Date(nowMs).toISOString(), approvalId],
  });
  if (result.rowsAffected !== 1) throw new OrderError("APPROVAL_INVALID", 403);
}

export async function consumeSupervisorApproval(
  input: ApprovalCheckInput,
): Promise<void> {
  await initDb();
  const now = input.now ?? Date.now();
  const id = await assertSupervisorApprovalOn(db, { ...input, now });
  const result = await db.batch(
    [
      {
        sql: "UPDATE supervisor_approvals SET used_at=? WHERE id=? AND used_at IS NULL",
        args: [new Date(now).toISOString(), id],
      },
    ],
    "write",
  );
  if (result[0].rowsAffected !== 1)
    throw new OrderError("APPROVAL_INVALID", 403);
}

/**
 * Read-only check for list widening (view_all_branches). Never throws: a
 * bad token simply means the caller keeps their own branch scope. The token
 * is not consumed, so the 15-second list poller can reuse it inside its
 * 10-minute window.
 */
export async function checkSupervisorApproval(input: {
  token?: string;
  action: SupervisorPinAction;
  branchId: string;
  actor: string;
  now?: number;
}): Promise<boolean> {
  await initDb();
  if (!input.token) return false;
  const row = await loadApproval(input.token);
  return (
    row != null &&
    approvalMatches(row, { ...input, now: input.now ?? Date.now() })
  );
}

/**
 * Read widening for the 'view_all_branches' approval: branch staff with a
 * live approval for their own branch see every branch in the orders list,
 * the live counts, and a single order detail. The approval is never consumed,
 * so it covers reads for its 10-minute window. Writes keep the branch scope.
 */
export async function widenedBranchScope(
  role: Role,
  branchScope: BranchScope,
  actor: string,
  token: string | null,
): Promise<BranchScope> {
  if (role !== "branch_staff" || branchScope.kind !== "branch" || !token)
    return branchScope;
  const ok = await checkSupervisorApproval({
    token,
    action: "view_all_branches",
    branchId: branchScope.branchId,
    actor,
  });
  return ok ? { kind: "all" } : branchScope;
}
