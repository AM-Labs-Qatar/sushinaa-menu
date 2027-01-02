import { currentStaff } from '@/cms/auth';
import { readMenu } from '@/cms/repository';
import { getSalesReport } from '@/ordering/sales-report';
import { parseSalesReportRequest } from '@/ordering/sales-report-query';
import { salesReportPrintHtml } from '@/ordering/sales-report-print-html';
import { OrderError } from '@/ordering/errors';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const staff = await currentStaff();
    if (!staff) throw new OrderError('UNAUTHENTICATED', 401);
    if (staff.role !== 'admin') throw new OrderError('FORBIDDEN', 403);
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const parsed = parseSalesReportRequest(staff.branchScope, params);
    const report = await getSalesReport(parsed);
    const { menu } = await readMenu();
    return new Response(salesReportPrintHtml(report, menu, parsed.branch), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof OrderError) {
      return Response.json({ code: error.code }, { status: error.status, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json({ code: 'TEMPORARILY_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
