import { db } from '@/cms/db';
import { withWriteTransaction } from '@/cms/transaction';
import { OrderError } from '@/ordering/errors';

/** Shared cashier and supervisor PIN lockout: 5 failures per 15 minutes. */
export const PIN_WINDOW_MS = 15 * 60 * 1000;
export const PIN_FAILURE_LIMIT = 5;

/**
 * Take one lockout slot before the PIN is checked. Concurrent attempts
 * serialize on this write, so a burst cannot all pass a stale failure count.
 * A correct PIN must call `releasePinAttempt`; a wrong PIN leaves the slot.
 */
export async function reservePinAttempt(key: string, now: number): Promise<void> {
  await withWriteTransaction(async (tx) => {
    await tx.execute({
      sql: 'DELETE FROM login_attempts WHERE started<=?',
      args: [now - PIN_WINDOW_MS],
    });
    const row = (await tx.execute({
      sql: 'SELECT failures FROM login_attempts WHERE key=? AND started>?',
      args: [key, now - PIN_WINDOW_MS],
    })).rows[0];
    if (row && Number(row.failures) >= PIN_FAILURE_LIMIT) throw new OrderError('PIN_LOCKED', 429);
    await tx.execute({
      sql: 'INSERT INTO login_attempts(key,failures,started) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET failures=failures+1',
      args: [key, now],
    });
  });
}

/** Undo a reserved slot after a correct PIN, without clearing earlier failures. */
export async function releasePinAttempt(key: string): Promise<void> {
  await db.batch([
    { sql: 'UPDATE login_attempts SET failures=failures-1 WHERE key=? AND failures>0', args: [key] },
    { sql: 'DELETE FROM login_attempts WHERE key=? AND failures<=0', args: [key] },
  ], 'write');
}

export function clearPinAttemptsStatement(key: string) {
  return { sql: 'DELETE FROM login_attempts WHERE key=?', args: [key] };
}
