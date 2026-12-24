import { auditContext } from '@/cms/audit';
import { openShiftBody, shiftsQuery } from '@/ordering/contracts';
import { failure, jsonBody, OrderError, reply, requireStaff } from '@/ordering/http';
import { rateAllowed } from '@/ordering/rate-limit';
import { loadPosShiftSettings } from '@/ordering/shift-settings';
import { getShiftState, listClosedBusinessDays, listClosedShifts, listTodayShifts, openShift } from '@/ordering/shifts';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, 'orders');
    const query = shiftsQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
    const state = await getShiftState(staff.branchScope, query.branch);
    if (staff.role === 'admin') {
      const history = await listClosedShifts(staff.role, query.branch);
      const todayShifts = await listTodayShifts(staff.role, staff.branchScope, query.branch);
      const dayHistory = await listClosedBusinessDays(staff.role, query.branch);
      const settings = await loadPosShiftSettings();
      return reply({ ...state, history, todayShifts, dayHistory, settings });
    }
    return reply(state);
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const staff = await requireStaff(request, 'orders');
    const ctx = auditContext(request, staff.cashier ?? staff.username);
    if (!await rateAllowed('staff', ctx.ip)) throw new OrderError('RATE_LIMIT', 429);
    const input = openShiftBody.parse(await jsonBody(request));
    return reply(await openShift(staff.branchScope, input, ctx), 201);
  } catch (error) {
    return failure(error);
  }
}
