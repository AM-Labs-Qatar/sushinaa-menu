import { createHash, timingSafeEqual } from 'node:crypto';
import { databaseUrl } from '@/cms/db';
import { assertOrderDatabaseAllowed } from '@/ordering/guard';
import { runSadadReconcile } from '@/ordering/reconcile-sadad';
import { reply, failure } from '@/ordering/http';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Production: CRON_SECRET is set on the sushinaa-menu Production project.
// Default RECONCILE_MODE=report (log only). Set RECONCILE_MODE=apply after
// checking Sadad panel orders 031206002 and 011130002. Never commit the secret.

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const actual = createHash('sha256').update(request.headers.get('authorization') ?? '').digest();
  const expected = createHash('sha256').update(`Bearer ${secret}`).digest();
  return timingSafeEqual(actual, expected);
}

export async function GET(request: Request) {
  try {
    assertOrderDatabaseAllowed(databaseUrl);
    if (!authorized(request)) {
      return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    return reply(await runSadadReconcile());
  } catch (error) {
    return failure(error);
  }
}
