import { staffPunchAutoPrintEnabled } from './staff-punch-auto-print';

export type StaffPunchPrintResult = 'skipped' | 'printed' | 'failed';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Claim and print a Staff Punch ticket. Failures are returned, never swallowed,
 * so the punch screen can show Retry print.
 */
export async function claimAndPrintStaffOrder(
  id: string,
  options: {
    storedPreference: string | null;
    fetchFn?: FetchLike;
    printFn: (orderId: string) => Promise<void>;
  },
): Promise<StaffPunchPrintResult> {
  if (!staffPunchAutoPrintEnabled(options.storedPreference)) return 'skipped';
  const fetchFn = options.fetchFn ?? fetch;
  let claim: Response | undefined;
  for (let attempt = 0; attempt < 2 && !claim; attempt++) {
    try {
      claim = await fetchFn(`/api/staff/orders/${id}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'auto' }),
      });
    } catch {
      if (attempt === 1) return 'failed';
    }
  }
  if (!claim?.ok) return 'failed';
  const body = await claim.json().catch(() => ({})) as { claimId?: string };
  if (!body.claimId) return 'failed';
  try {
    await options.printFn(id);
    const done = await fetchFn(`/api/staff/orders/${id}/print/done`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claimId: body.claimId }),
    });
    return done.ok ? 'printed' : 'failed';
  } catch {
    return 'failed';
  }
}
