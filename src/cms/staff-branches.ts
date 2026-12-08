import { db, initDb } from '@/cms/db';
import { BRANCHES, type BranchId } from '@/branches/branches';

export function knownBranchIds(ids: string[]): BranchId[] {
  const allowed = new Set(BRANCHES.map((branch) => branch.slug));
  const unique: BranchId[] = [];
  for (const id of ids) {
    if (!allowed.has(id as BranchId)) continue;
    if (unique.includes(id as BranchId)) continue;
    unique.push(id as BranchId);
  }
  return unique;
}

export async function assignedBranches(userId: string): Promise<BranchId[]> {
  await initDb();
  const rows = (await db.execute({
    sql: 'SELECT branch_id FROM staff_user_branches WHERE user_id=? ORDER BY branch_id',
    args: [userId],
  })).rows;
  if (rows.length) return knownBranchIds(rows.map((row) => String(row.branch_id)));
  const legacy = (await db.execute({
    sql: 'SELECT branch_id FROM staff_users WHERE id=?',
    args: [userId],
  })).rows[0];
  if (legacy?.branch_id == null) return [];
  return knownBranchIds([String(legacy.branch_id)]);
}
