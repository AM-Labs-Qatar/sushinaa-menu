import { db } from "./db";
import type { DbTransaction } from "./sql";

/**
 * One owner for the write-transaction lifecycle: run `work`, commit on
 * success, roll back on any throw (including a failed commit), always close.
 */
export async function withWriteTransaction<T>(
  work: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  const tx = await db.transaction("write");
  let committed = false;
  try {
    const value = await work(tx);
    await tx.commit();
    committed = true;
    return value;
  } finally {
    if (!committed) await tx.rollback().catch(() => undefined);
    tx.close();
  }
}
