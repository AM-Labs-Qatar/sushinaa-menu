import { failure, requireStaff } from '@/ordering/http';
import { loadAdminSalesReport } from '@/ordering/sales-report-http';
import { salesReportPdf } from '@/ordering/sales-report-pdf';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireStaff(undefined, 'orders');
    const { parsed, report, menu } = await loadAdminSalesReport(request);
    const pdf = await salesReportPdf(report, menu, { branchId: parsed.branch, allBranches: !parsed.branch });
    return new Response(Buffer.from(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="sushinaa-sales-${report.period.from}-${report.period.to}.pdf"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return failure(error);
  }
}
