import { failure, requireStaff } from '@/ordering/http';
import { loadAdminSalesReport } from '@/ordering/sales-report-http';
import { salesReportPrintHtml } from '@/ordering/sales-report-print-html';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireStaff(undefined, 'orders');
    const { parsed, report, menu } = await loadAdminSalesReport(request);
    return new Response(salesReportPrintHtml(report, menu, parsed.branch), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return failure(error);
  }
}
