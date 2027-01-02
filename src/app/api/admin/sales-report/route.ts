import { failure, reply, requireStaff } from '@/ordering/http';
import { loadAdminSalesReport } from '@/ordering/sales-report-http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requireStaff(undefined, 'orders');
    const { report } = await loadAdminSalesReport(request);
    return reply(report);
  } catch (error) {
    return failure(error);
  }
}
