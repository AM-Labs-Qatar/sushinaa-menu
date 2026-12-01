import { auditContext } from '@/cms/audit';
import { orderId, statusBody } from '@/ordering/contracts';
import { transitionOrder } from '@/ordering/orders';
import { rateAllowed } from '@/ordering/rate-limit';
import { requireStaff, reply, failure, jsonBody, OrderError } from '@/ordering/http';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const staff = await requireStaff(request, 'orders');
    const ctx = auditContext(request, staff.username);
    if (!await rateAllowed('staff', ctx.ip)) throw new OrderError('RATE_LIMIT',429);
    const raw = await jsonBody(request) as Record<string, unknown>;
    const { approvalToken, ...rest } = raw;
    await transitionOrder(staff.branchScope, orderId.parse((await params).id), statusBody.parse(rest), ctx, new Date(), staff.role, typeof approvalToken === 'string' ? approvalToken : undefined);
    return reply({ ok: true });
  } catch (error) { return failure(error); }
}
