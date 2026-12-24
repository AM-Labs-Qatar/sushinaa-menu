import { auditContext } from '@/cms/audit';
import { posShiftSettingsBody } from '@/ordering/contracts';
import { failure, jsonBody, OrderError, reply, requireStaff } from '@/ordering/http';
import { rateAllowed } from '@/ordering/rate-limit';
import { loadPosShiftSettings, updatePosShiftSettings } from '@/ordering/shift-settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const staff = await requireStaff(undefined, 'orders');
    if (staff.role !== 'admin') throw new OrderError('FORBIDDEN', 403);
    return reply(await loadPosShiftSettings());
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const staff = await requireStaff(request, 'orders');
    const ctx = auditContext(request, staff.cashier ?? staff.username);
    if (!await rateAllowed('staff', ctx.ip)) throw new OrderError('RATE_LIMIT', 429);
    const input = posShiftSettingsBody.parse(await jsonBody(request));
    return reply(await updatePosShiftSettings(staff.role, input, ctx));
  } catch (error) {
    return failure(error);
  }
}
