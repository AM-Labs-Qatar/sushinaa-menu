import type { DbRow, SqlStatement } from "@/cms/sql";
import { OrderError } from "./errors";
import type { BranchScope } from "./scope";
import { branchClause } from "./scope";

/** Run an insert only when the previous statement in the batch changed one row. */
export function afterChange(statement: SqlStatement): SqlStatement {
  if (typeof statement === "string")
    throw new Error("Expected a parameterized audit insert");
  return {
    ...statement,
    sql: statement.sql.replace(
      "VALUES (?,?,?,?,?,?,?,?,?)",
      "SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1",
    ),
  };
}

/**
 * After a guarded order write changed no row: 409 STALE_STATUS when the order
 * is still visible in this branch scope (someone else moved it first),
 * otherwise 404 NOT_FOUND. One owner for status, void and payment correction.
 */
export async function throwStaleOrNotFound(
  executor: { execute(statement: SqlStatement): Promise<{ rows: DbRow[] }> },
  scope: BranchScope,
  id: string,
): Promise<never> {
  const branch = branchClause(scope);
  const visible = (
    await executor.execute({
      sql: `SELECT id FROM orders WHERE id=? AND ${branch.sql}`,
      args: [id, ...branch.args],
    })
  ).rows[0];
  throw new OrderError(
    visible ? "STALE_STATUS" : "NOT_FOUND",
    visible ? 409 : 404,
  );
}
