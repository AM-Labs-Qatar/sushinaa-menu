import { db } from '@/cms/db';
import { withWriteTransaction } from '@/cms/transaction';
import { auditInsert, type AuditContext } from '@/cms/audit';
import type { Role } from '@/cms/permissions';
import { afterChange } from './write';
import { OrderError } from './http';
import { DEFAULT_VARIANCE_ALERT_MINOR } from './shift-math';

export type PosShiftSettings = {
  varianceAlertMinor: number;
  ownerEmails: string[];
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseEmails(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && EMAIL.test(item));
  } catch {
    return [];
  }
}

export const POS_SHIFT_SETTINGS_SQL = 'SELECT variance_alert_minor, owner_emails_json FROM pos_shift_settings WHERE id=1';

export function parsePosShiftSettingsRow(row: Record<string, unknown> | undefined): PosShiftSettings {
  return {
    varianceAlertMinor: row?.variance_alert_minor == null
      ? DEFAULT_VARIANCE_ALERT_MINOR
      : Number(row.variance_alert_minor),
    ownerEmails: parseEmails(row?.owner_emails_json),
  };
}

export async function loadPosShiftSettings(
  executor: Pick<typeof db, 'execute'> = db,
): Promise<PosShiftSettings> {
  const row = (await executor.execute({ sql: POS_SHIFT_SETTINGS_SQL })).rows[0];
  return parsePosShiftSettingsRow(row);
}

export async function updatePosShiftSettings(
  role: Role,
  input: { varianceAlertMinor: number; ownerEmails: string[] },
  ctx: AuditContext,
): Promise<PosShiftSettings> {
  if (role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  if (!Number.isSafeInteger(input.varianceAlertMinor) || input.varianceAlertMinor < 0) {
    throw new OrderError('INVALID', 400);
  }
  const ownerEmails = [...new Set(input.ownerEmails.map((email) => email.trim().toLowerCase()))];
  if (ownerEmails.some((email) => !EMAIL.test(email) || email.length > 120) || ownerEmails.length > 10) {
    throw new OrderError('INVALID', 400);
  }
  await withWriteTransaction(async (tx) => {
    await tx.batch([
      {
        sql: `INSERT INTO pos_shift_settings (id, variance_alert_minor, owner_emails_json)
          VALUES (1, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            variance_alert_minor=excluded.variance_alert_minor,
            owner_emails_json=excluded.owner_emails_json`,
        args: [input.varianceAlertMinor, JSON.stringify(ownerEmails)],
      },
      afterChange(auditInsert(ctx, {
        action: 'shift.settings_updated',
        entityType: 'shift_settings',
        entityId: '1',
        label: 'pos',
        diff: { varianceAlertMinor: input.varianceAlertMinor, ownerEmailCount: ownerEmails.length },
      })),
    ]);
  });
  return { varianceAlertMinor: input.varianceAlertMinor, ownerEmails };
}
