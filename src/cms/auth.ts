import { cookies } from "next/headers";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { db, initDb } from "./db";
import type { SqlStatement } from "./sql";
import { auditInsert, type AuditContext } from "./audit";
import { hashPassword, verifyPassword } from "./passwords";
import type { Role } from "./permissions";
import { scopeFor, type BranchScope } from "@/ordering/scope";
import { assignedBranches } from "@/cms/staff-branches";
import type { BranchId } from "@/branches/branches";
import { OrderError } from "@/ordering/errors";
const COOKIE = "sushinaa-admin";
export const tokenHash = (s: string) =>
  createHash("sha256").update(s).digest("hex");
const digest = tokenHash;

export type StaffPrincipal = {
  userId: string;
  username: string;
  role: Role;
  branchScope: BranchScope;
  allowedBranches: readonly BranchId[];
  cashier?: string;
};
export type LoginResult = {
  needsBranch: boolean;
  branches: BranchId[];
};

function scopeFromActive(
  role: Role,
  activeBranchId: string | null,
  allowed: readonly BranchId[],
): BranchScope {
  if (role === "admin") return { kind: "all" };
  if (activeBranchId && allowed.includes(activeBranchId as BranchId)) {
    return scopeFor(role, activeBranchId);
  }
  // Single assigned branch: treat as the working branch even if the session
  // row never set active_branch_id (legacy sessions / auto-select path).
  if (!activeBranchId && allowed.length === 1)
    return scopeFor(role, allowed[0]);
  return { kind: "none" };
}

// Replace this adapter when moving to a real identity provider.
// Fails closed: with no configured credentials nobody can sign in.
export function validCredentials(username: string, password: string) {
  const expectedUsername = process.env.CMS_ADMIN_USERNAME;
  const expectedPassword = process.env.CMS_ADMIN_PASSWORD;
  if (!expectedUsername || !expectedPassword) return false;
  const equal = (a: string, b: string) =>
    timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
  const userOk = equal(username, expectedUsername);
  const passwordOk = equal(password, expectedPassword);
  return userOk && passwordOk;
}
// The one admin account; recorded as who made each change.
export function adminName() {
  return process.env.CMS_ADMIN_USERNAME ?? null;
}
async function upsertEnvAdmin() {
  const username = adminName();
  const password = process.env.CMS_ADMIN_PASSWORD;
  if (!username || !password) return;
  const existing = (
    await db.execute({
      sql: "SELECT id, disabled_at FROM staff_users WHERE username=?",
      args: [username],
    })
  ).rows[0];
  // A disabled env admin stays disabled. Sign-in must not silently
  // re-enable it or reset its password; another admin re-enables it.
  if (existing && existing.disabled_at != null) return;
  const passwordHash = await hashPassword(password);
  const now = new Date().toISOString();
  if (!existing) {
    await db.execute({
      sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
        VALUES (?,?,?,'admin',NULL,1,NULL,?,?)`,
      args: [`US-${randomUUID()}`, username, passwordHash, now, now],
    });
    return;
  }
  await db.execute({
    sql: "UPDATE staff_users SET password_hash=?, role='admin', branch_id=NULL, disabled_at=NULL, updated_at=? WHERE id=?",
    args: [passwordHash, now, String(existing.id)],
  });
}

export async function staffPasswordMatches(username: string, password: string) {
  await initDb();
  const row = (
    await db.execute({
      sql: "SELECT password_hash, disabled_at FROM staff_users WHERE username=?",
      args: [username],
    })
  ).rows[0];
  if (!row || row.disabled_at) {
    await verifyPassword(password, "scrypt$00$00");
    return false;
  }
  return verifyPassword(password, String(row.password_hash));
}

export async function staffFromToken(
  token: string | undefined,
): Promise<StaffPrincipal | null> {
  if (!token) return null;
  await initDb();
  const row = (
    await db.execute({
      sql: `SELECT u.id, u.username, u.role, s.active_branch_id, s.active_cashier
        FROM staff_sessions s
        JOIN staff_users u ON u.id = s.user_id AND u.auth_version = s.auth_version
        WHERE s.token_hash=? AND s.expires>? AND u.disabled_at IS NULL`,
      args: [digest(token), Date.now()],
    })
  ).rows[0];
  if (!row) return null;
  const role: Role = row.role === "admin" ? "admin" : "branch_staff";
  const allowed =
    role === "admin" ? [] : await assignedBranches(String(row.id));
  if (role === "branch_staff" && allowed.length === 0) return null;
  const active =
    row.active_branch_id == null ? null : String(row.active_branch_id);
  return {
    userId: String(row.id),
    username: String(row.username),
    role,
    allowedBranches: allowed,
    branchScope: scopeFromActive(role, active, allowed),
    cashier:
      typeof row.active_cashier === "string" && row.active_cashier
        ? row.active_cashier
        : String(row.username),
  };
}

export async function currentStaff() {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  return staffFromToken(token);
}

export async function authenticated() {
  return (await currentStaff()) !== null;
}

export function needsBranchSelection(staff: StaffPrincipal) {
  return (
    staff.role === "branch_staff" &&
    staff.branchScope.kind !== "branch" &&
    staff.allowedBranches.length > 0
  );
}

/** Starts a fresh session; any session this browser already had is ended. */
export async function login(
  audit: AuditContext,
  also: SqlStatement[] = [],
  username?: string,
): Promise<LoginResult> {
  await initDb();
  const name = username ?? adminName();
  if (!name) throw new Error("Sign-in is not configured");
  if (name === adminName()) await upsertEnvAdmin();
  const user = (
    await db.execute({
      sql: "SELECT id, auth_version, disabled_at, role FROM staff_users WHERE username=?",
      args: [name],
    })
  ).rows[0];
  if (!user || user.disabled_at) throw new Error("Sign-in failed");
  const role: Role = user.role === "admin" ? "admin" : "branch_staff";
  const branches =
    role === "admin" ? [] : await assignedBranches(String(user.id));
  if (role === "branch_staff" && branches.length === 0)
    throw new Error("Sign-in failed");
  const needsBranch = role === "branch_staff" && branches.length > 1;
  const activeBranchId =
    role === "branch_staff" && branches.length === 1 ? branches[0] : null;
  const jar = await cookies();
  const previous = jar.get(COOKIE)?.value;
  const token = randomBytes(32).toString("hex");
  const maxAge = 60 * 60 * 8;
  const now = Date.now();
  await db.batch(
    [
      ...also,
      { sql: "DELETE FROM staff_sessions WHERE expires<=?", args: [now] },
      ...(previous
        ? [
            {
              sql: "DELETE FROM staff_sessions WHERE token_hash=?",
              args: [digest(previous)],
            },
          ]
        : []),
      {
        sql: "INSERT INTO staff_sessions (token_hash,user_id,auth_version,expires,created_at,active_branch_id) VALUES (?,?,?,?,?,?)",
        args: [
          digest(token),
          String(user.id),
          Number(user.auth_version),
          now + maxAge * 1000,
          new Date(now).toISOString(),
          activeBranchId,
        ],
      },
      auditInsert(audit, { action: "session.sign_in", entityType: "session" }),
    ],
    "write",
  );
  jar.set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge,
  });
  return { needsBranch, branches };
}

/** Sets the working branch once for this session. Locked until sign-out. */
export async function setSessionBranch(
  branchId: BranchId,
  options?: { audit?: AuditContext; principal?: StaffPrincipal },
) {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) throw new OrderError("UNAUTHENTICATED", 401);
  await initDb();
  const principal = options?.principal ?? (await staffFromToken(token));
  if (!principal) throw new OrderError("UNAUTHENTICATED", 401);
  if (principal.role !== "branch_staff") throw new OrderError("FORBIDDEN", 403);
  if (!principal.allowedBranches.includes(branchId))
    throw new OrderError("INVALID", 400);
  if (principal.branchScope.kind === "branch") {
    // Already locked (auto-selected or previously chosen).
    if (principal.branchScope.branchId === branchId)
      return { ok: true as const };
    throw new OrderError("CONFLICT", 409);
  }
  const updated = await db.execute({
    sql: `UPDATE staff_sessions SET active_branch_id=?
      WHERE token_hash=? AND active_branch_id IS NULL AND expires>?`,
    args: [branchId, digest(token), Date.now()],
  });
  if (updated.rowsAffected !== 1) throw new OrderError("CONFLICT", 409);
  if (options?.audit) {
    await db.execute(
      auditInsert(
        { ...options.audit, actor: principal.username },
        {
          action: "session.branch_selected",
          entityType: "session",
          label: branchId,
          diff: { branchId },
        },
      ),
    );
  }
  return { ok: true as const };
}

/** Ends the session; a signed-in session is recorded as a sign-out. */
export async function logout(audit: AuditContext | null) {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    // The browser session must end even if the database is unreachable:
    // a failed sign-out that leaves the cookie behind looks like the
    // button did nothing. Log the failure instead of failing the sign-out.
    try {
      await initDb();
      await db.batch(
        [
          {
            sql: "DELETE FROM staff_sessions WHERE token_hash=?",
            args: [digest(token)],
          },
          ...(audit
            ? [
                auditInsert(audit, {
                  action: "session.sign_out",
                  entityType: "session",
                }),
              ]
            : []),
        ],
        "write",
      );
    } catch (error) {
      console.error("Failed to end admin session in the database", error);
    }
  }
  jar.delete(COOKIE);
}
// CSRF check for admin writes: the browser-set Origin must name the host the
// browser sent the request to. Compare with the Host header (or, on Vercel only,
// the platform-managed x-forwarded-host), not request.url, which under
// `next dev --hostname 0.0.0.0` is the bind address, not the address used.
// Never trust client-supplied X-Forwarded-Host outside Vercel. A bare
// `next start` / LAN preview forwards that header unchanged and would open CSRF.
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = process.env.VERCEL
    ? request.headers.get("x-forwarded-host")?.split(",")[0].trim() ||
      request.headers.get("host")
    : request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}
