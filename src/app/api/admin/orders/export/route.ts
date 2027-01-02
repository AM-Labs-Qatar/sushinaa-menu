import { requireStaff, failure } from '@/ordering/http';
import { orderQuery } from '@/ordering/contracts';
import { iterateOrderExportCsv } from '@/ordering/order-export-stream';
import { operationScope, qatarDate } from '@/ordering/operations-calendar';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const staff = await requireStaff(undefined, 'orders');
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const query = orderQuery.parse({ ...params, limit: 100, page: 1 });
    const scope = operationScope(staff.branchScope, query.branch);
    const from = query.from ?? 'all';
    const to = query.to ?? qatarDate(new Date());
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for await (const chunk of iterateOrderExportCsv(
            scope,
            query,
            query.mine === '1' ? staff.username : undefined,
          )) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sushinaa-orders-${from}-${to}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return failure(error);
  }
}
