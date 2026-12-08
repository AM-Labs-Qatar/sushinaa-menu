import { z } from 'zod';
import { currentStaff, setSessionBranch, sameOrigin } from '@/cms/auth';
import { branchId } from '@/ordering/contracts';
import { OrderError, reply, failure, jsonBody } from '@/ordering/http';

export const dynamic = 'force-dynamic';

const body = z.object({ branchId }).strict();

export async function POST(request: Request) {
  try {
    if (!sameOrigin(request)) return reply({ code: 'FORBIDDEN' }, 403);
    if (!await currentStaff()) throw new OrderError('UNAUTHENTICATED', 401);
    const input = body.parse(await jsonBody(request));
    return reply(await setSessionBranch(input.branchId));
  } catch (error) {
    return failure(error);
  }
}
