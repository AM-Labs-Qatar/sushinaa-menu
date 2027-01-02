import { requireStaff } from './http';
import { OrderError } from './errors';
import { readMenu } from '@/cms/repository';
import { getSalesReport } from './sales-report';
import { parseSalesReportRequest } from './sales-report-query';

export async function loadAdminSalesReport(request: Request) {
  const staff = await requireStaff(undefined, 'orders');
  if (staff.role !== 'admin') throw new OrderError('FORBIDDEN', 403);
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = parseSalesReportRequest(staff.branchScope, params);
  const report = await getSalesReport(parsed);
  const { menu } = await readMenu();
  return { staff, parsed, report, menu };
}
