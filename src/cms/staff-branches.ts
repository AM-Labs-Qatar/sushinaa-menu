import { db, initDb } from "@/cms/db";
import { BRANCHES, type BranchId } from "@/branches/branches";

const CANONICAL_ORDER: readonly BranchId[] = BRANCHES.map(
  (branch) => branch.slug,
);
const KNOWN_BRANCHES = new Set<string>(CANONICAL_ORDER);

export function knownBranchIds(ids: readonly string[]): BranchId[] {
  const present = new Set(ids.filter((id) => KNOWN_BRANCHES.has(id)));
  return CANONICAL_ORDER.filter((slug) => present.has(slug));
}

export async function assignedBranches(userId: string): Promise<BranchId[]> {
  await initDb();
  const rows = (
    await db.execute({
      sql: "SELECT branch_id FROM staff_user_branches WHERE user_id=? ORDER BY branch_id",
      args: [userId],
    })
  ).rows;
  if (rows.length)
    return knownBranchIds(rows.map((row) => String(row.branch_id)));
  const legacy = (
    await db.execute({
      sql: "SELECT branch_id FROM staff_users WHERE id=?",
      args: [userId],
    })
  ).rows[0];
  if (legacy?.branch_id == null) return [];
  return knownBranchIds([String(legacy.branch_id)]);
}
