import { randomUUID } from 'node:crypto';
import { db, initDb } from '@/cms/db';
import { withWriteTransaction } from '@/cms/transaction';
import { auditInsert, type AuditContext } from '@/cms/audit';
import { hashPassword } from '@/cms/passwords';
import type { Role } from '@/cms/permissions';
import { OrderError } from '@/ordering/errors';
import type { BranchId } from '@/branches/branches';
import type { StaffPrincipal } from '@/cms/auth';
import { assignedBranches, knownBranchIds } from '@/cms/staff-branches';

export type StaffChange = {
  role?: Role;
  branchIds?: BranchId[];
  /** @deprecated prefer branchIds; single-branch shorthand */
  branchId?: BranchId | null;
  password?: string;
  disabled?: boolean;
};

export { assignedBranches };

function deny(actor: StaffPrincipal, ctx: AuditContext) {
  return db.execute(auditInsert(ctx, {
    action: 'user.change_denied',
    entityType: 'user',
    entityId: actor.userId,
  }));
}

/** Normalize create/change branch input. Admin → []; branch staff → non-empty. */
export function resolveBranchIds(
  role: Role,
  input: { branchIds?: BranchId[]; branchId?: BranchId | null },
  current?: BranchId[],
): BranchId[] {
  if (role === 'admin') return [];
  if (input.branchIds !== undefined) return knownBranchIds(input.branchIds);
  if (input.branchId !== undefined) return input.branchId ? knownBranchIds([input.branchId]) : [];
  return current ?? [];
}

export async function listStaff() {
  await initDb();
  const rows = (await db.execute('SELECT id,username,role,branch_id,disabled_at,created_at FROM staff_users ORDER BY username')).rows;
  const branchRows = (await db.execute('SELECT user_id, branch_id FROM staff_user_branches ORDER BY branch_id')).rows;
  const byUser = new Map<string, string[]>();
  for (const row of branchRows) {
    const userId = String(row.user_id);
    const list = byUser.get(userId);
    if (list) list.push(String(row.branch_id));
    else byUser.set(userId, [String(row.branch_id)]);
  }
  return rows.map((row) => {
    const id = String(row.id);
    const raw = byUser.get(id);
    const branchIds = raw?.length
      ? knownBranchIds(raw)
      : row.branch_id == null ? [] : knownBranchIds([String(row.branch_id)]);
    return {
      id,
      username: String(row.username),
      role: String(row.role),
      branchId: branchIds[0] ?? null,
      branchIds,
      disabled: row.disabled_at != null,
    };
  });
}

export type StaffListRow = Awaited<ReturnType<typeof listStaff>>[number];

export async function createStaff(
  actor: StaffPrincipal,
  input: { username: string; password: string; role: Role; branchIds?: BranchId[]; branchId?: BranchId | null },
  ctx: AuditContext,
) {
  if (actor.role !== 'admin') {
    await deny(actor, ctx);
    throw new OrderError('FORBIDDEN', 403);
  }
  await initDb();
  const branchIds = resolveBranchIds(input.role, input);
  if (input.role === 'branch_staff' && branchIds.length === 0) throw new OrderError('INVALID', 400);
  const id = `US-${randomUUID()}`;
  const now = new Date().toISOString();
  const passwordHash = await hashPassword(input.password);
  const primary = branchIds[0] ?? null;
  try {
    await withWriteTransaction(async (tx) => {
      await tx.execute({
        sql: `INSERT INTO staff_users (id,username,password_hash,role,branch_id,auth_version,disabled_at,created_at,updated_at)
          VALUES (?,?,?,?,?,1,NULL,?,?)`,
        args: [id, input.username, passwordHash, input.role, primary, now, now],
      });
      for (const branchId of branchIds) {
        await tx.execute({
          sql: 'INSERT INTO staff_user_branches (user_id, branch_id) VALUES (?,?)',
          args: [id, branchId],
        });
      }
      await tx.execute(auditInsert(ctx, {
        action: 'user.changed',
        entityType: 'user',
        entityId: id,
        diff: {
          role: { from: null, to: input.role },
          branch: { from: null, to: primary },
          branches: { from: null, to: branchIds },
        },
      }));
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/UNIQUE/i.test(message)) throw new OrderError('CONFLICT', 409);
    throw error;
  }
  return { id };
}

export async function changeStaff(actor: StaffPrincipal, userId: string, input: StaffChange, ctx: AuditContext) {
  if (actor.role !== 'admin') {
    await deny(actor, ctx);
    throw new OrderError('FORBIDDEN', 403);
  }
  await initDb();
  const current = (await db.execute({
    sql: 'SELECT role,branch_id,disabled_at,password_hash FROM staff_users WHERE id=?',
    args: [userId],
  })).rows[0];
  if (!current) throw new OrderError('NOT_FOUND', 404);
  // No self-disable: an admin signed in with an account cannot lock
  // themselves out of the CMS. Applies to any role; non-admins are already
  // refused above, so this is the admin disabling their own account.
  if (input.disabled === true && userId === actor.userId) {
    await deny(actor, ctx);
    throw new OrderError('CANNOT_DISABLE_SELF', 403);
  }
  const role = input.role ?? (current.role === 'admin' ? 'admin' : 'branch_staff');
  const currentBranches = await assignedBranches(userId);
  const branchTouched = input.branchIds !== undefined || input.branchId !== undefined || input.role !== undefined;
  const branchIds = branchTouched
    ? resolveBranchIds(role, input, currentBranches)
    : (role === 'admin' ? [] : currentBranches);
  if (role === 'branch_staff' && branchIds.length === 0) throw new OrderError('INVALID', 400);
  const primary = branchIds[0] ?? null;
  const disabledAt = input.disabled === undefined ? (current.disabled_at == null ? null : String(current.disabled_at)) : input.disabled ? new Date().toISOString() : null;
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  if (role !== current.role) diff.role = { from: current.role, to: role };
  if (String(primary ?? '') !== String(current.branch_id ?? '') || JSON.stringify(branchIds) !== JSON.stringify(currentBranches)) {
    diff.branch = { from: current.branch_id ?? null, to: primary };
    diff.branches = { from: currentBranches, to: branchIds };
  }
  if (input.password) diff.password = { from: 'set', to: 'reset' };
  if ((disabledAt == null) !== (current.disabled_at == null)) diff.disabled = { from: current.disabled_at != null, to: disabledAt != null };
  const now = new Date().toISOString();
  try {
    await withWriteTransaction(async (tx) => {
      // Last active admin: disabling or demoting the only active admin would
      // leave the CMS with nobody able to manage staff. Count inside this
      // write so concurrent disables cannot both observe a spare admin.
      const live = (await tx.execute({
        sql: 'SELECT role, disabled_at FROM staff_users WHERE id=?',
        args: [userId],
      })).rows[0];
      if (!live) throw new OrderError('NOT_FOUND', 404);
      const liveActiveAdmin = live.role === 'admin' && live.disabled_at == null;
      const remainsActiveAdmin = role === 'admin' && disabledAt == null;
      if (liveActiveAdmin && !remainsActiveAdmin) {
        const others = (await tx.execute({
          sql: "SELECT COUNT(*) AS n FROM staff_users WHERE role='admin' AND disabled_at IS NULL AND id != ?",
          args: [userId],
        })).rows[0];
        if (Number(others?.n ?? 0) === 0) throw new OrderError('LAST_ACTIVE_ADMIN', 403);
      }
      const updated = await tx.execute({
        sql: `UPDATE staff_users SET role=?, branch_id=?, password_hash=COALESCE(?, password_hash), disabled_at=?, auth_version=auth_version+1, updated_at=? WHERE id=?`,
        args: [role, primary, passwordHash, disabledAt, now, userId],
      });
      if (updated.rowsAffected !== 1) throw new OrderError('NOT_FOUND', 404);
      await tx.execute({ sql: 'DELETE FROM staff_user_branches WHERE user_id=?', args: [userId] });
      for (const branchId of branchIds) {
        await tx.execute({
          sql: 'INSERT INTO staff_user_branches (user_id, branch_id) VALUES (?,?)',
          args: [userId, branchId],
        });
      }
      await tx.execute({ sql: 'DELETE FROM staff_sessions WHERE user_id=?', args: [userId] });
      await tx.execute(auditInsert(ctx, { action: 'user.changed', entityType: 'user', entityId: userId, diff }));
    });
  } catch (error) {
    if (error instanceof OrderError && error.code === 'LAST_ACTIVE_ADMIN') await deny(actor, ctx);
    throw error;
  }
}
