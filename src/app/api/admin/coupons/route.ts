import { z } from 'zod';
import { databaseUrl } from '@/cms/db';
import { currentStaff } from '@/cms/auth';
import { generateCode } from '@/ordering/coupons/code';
import { createCoupon, listCoupons } from '@/ordering/coupons/repository';
import { CouponError, type CouponKind } from '@/ordering/coupons/types';
import { assertOrderDatabaseAllowed } from '@/ordering/guard';
import { OrderError, failure, jsonBody, reply, requireStaff, writeAccess } from '@/ordering/http';
import { checkSupervisorApproval, consumeSupervisorApproval } from '@/ordering/supervisor-approval';

export const dynamic = 'force-dynamic';

const generateBody = z.object({ generate: z.literal(true) }).strict();
const createBody = z.object({
  code: z.string().trim().min(1).max(32),
  kind: z.enum(['percent', 'amount']),
  value: z.string().trim().min(1).max(12),
  expiresAt: z.string().trim().min(1).max(40),
}).strict();
const postBody = z.union([generateBody, createBody]);

function storedValue(kind: CouponKind, raw: string): number {
  if (kind === 'percent') {
    if (!/^\d{1,2}$/.test(raw)) throw new CouponError('INVALID_VALUE');
    return Number(raw);
  }
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) throw new CouponError('INVALID_VALUE');
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor < 1) throw new CouponError('INVALID_VALUE');
  return minor;
}

function asHttp(error: unknown) {
  if (error instanceof CouponError) {
    const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'CONFLICT' ? 409 : 400;
    return failure(new OrderError(error.code, status));
  }
  return failure(error);
}

export async function GET() {
  try {
    assertOrderDatabaseAllowed(databaseUrl);
    await requireStaff(undefined, 'users');
    return reply(await listCoupons());
  } catch (error) { return asHttp(error); }
}

export async function POST(request: Request) {
  try {
    assertOrderDatabaseAllowed(databaseUrl);
    writeAccess(request);
    const body = postBody.parse(await jsonBody(request));
    const generating = 'generate' in body;
    await couponAuthor(request, generating);
    if (generating) return reply({ code: generateCode() });
    return reply(await createCoupon({
      code: (body as { code: string }).code,
      kind: (body as { kind: CouponKind }).kind,
      value: storedValue((body as { kind: CouponKind }).kind, (body as { value: string }).value),
      expiresAt: (body as { expiresAt: string }).expiresAt,
    }), 201);
  } catch (error) { return asHttp(error); }
}

/**
 * Coupon creation: admins create directly. Branch staff create once with a
 * supervisor approval for their branch. Generating a random code string has
 * no side effect, so it only checks the approval without consuming it.
 */
async function couponAuthor(request: Request, generating: boolean) {
  const user = await currentStaff();
  if (!user) throw new OrderError('UNAUTHENTICATED', 401);
  if (user.role === 'admin') return user;
  if (user.role === 'branch_staff' && user.branchScope.kind === 'branch') {
    const token = request.headers.get('x-supervisor-approval');
    if (!token) throw new OrderError('FORBIDDEN', 403);
    const approval = { token, action: 'coupon_generate' as const, branchId: user.branchScope.branchId, actor: user.username };
    if (generating) {
      if (await checkSupervisorApproval(approval)) return user;
    } else {
      await consumeSupervisorApproval(approval);
      return user;
    }
  }
  throw new OrderError('FORBIDDEN', 403);
}
