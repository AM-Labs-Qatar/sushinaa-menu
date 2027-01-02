import { failure, requireStaff } from '@/ordering/http';
import { loadAdminSalesReport } from '@/ordering/sales-report-http';
import { salesReportCsv } from '@/ordering/sales-report-csv';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireStaff(undefined, 'orders');
    const { parsed, report, menu } = await loadAdminSalesReport(request);
    const csv = salesReportCsv(report, menu, !parsed.branch);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sushinaa-sales-${report.period.from}-${report.period.to}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return failure(error);
  }
}
