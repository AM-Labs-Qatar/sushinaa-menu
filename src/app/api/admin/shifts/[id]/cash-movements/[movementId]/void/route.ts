import { auditContext } from '@/cms/audit';
import { cashMovementId, shiftId } from '@/ordering/contracts';
import { failure, OrderError, reply, requireStaff } from '@/ordering/http';
import { rateAllowed } from '@/ordering/rate-limit';
import { voidCashMovement } from '@/ordering/shifts';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string; movementId: string }> }) {
  try {
    const staff = await requireStaff(request, 'orders');
    const ctx = auditContext(request, staff.username);
    if (!await rateAllowed('staff', ctx.ip)) throw new OrderError('RATE_LIMIT', 429);
    const parsed = await params;
    const id = shiftId.parse(parsed.id);
    const movementId = cashMovementId.parse(parsed.movementId);
    return reply(await voidCashMovement(staff.branchScope, id, movementId, ctx));
  } catch (error) {
    return failure(error);
  }
}
