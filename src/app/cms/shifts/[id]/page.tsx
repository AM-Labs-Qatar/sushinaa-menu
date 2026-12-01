import { notFound, redirect } from 'next/navigation';
import { currentStaff } from '@/cms/auth';
import { OrderError } from '@/ordering/http';
import { getClosedShift } from '@/ordering/shifts';
import { ShiftReportView } from '@/components/admin/ShiftReportView';

export const dynamic = 'force-dynamic';

/** Admin-only printable close-of-day shift report. Staff have no URL back to closed reports. */
export default async function ShiftReportPage({ params }: { params: Promise<{ id: string }> }) {
  const staff = await currentStaff();
  if (!staff) redirect('/admin/login');
  if (staff.role !== 'admin') redirect('/admin');

  let shift;
  try {
    shift = await getClosedShift(staff.role, (await params).id);
  } catch (error) {
    if (error instanceof OrderError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }

  return (
    <main style={{ maxWidth: 760, margin: '24px auto', padding: '0 16px' }}>
      <ShiftReportView shift={shift} lang="en" />
    </main>
  );
}
