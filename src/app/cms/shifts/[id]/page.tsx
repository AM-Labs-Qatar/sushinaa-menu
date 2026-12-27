import { notFound, redirect } from "next/navigation";
import { currentStaff } from "@/cms/auth";
import { getMenu } from "@/cms/repository";
import { CashierOutReport } from "@/components/order/CashierOutReport";
import { OrderError } from "@/ordering/http";
import { getClosedShift } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

/** Admin-only printable 80mm thermal Cashier-Out Report. Staff have no URL back to closed reports. */
export default async function ShiftReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (staff.role !== "admin") redirect("/admin");

  let shift;
  try {
    shift = await getClosedShift(staff.role, (await params).id);
  } catch (error) {
    if (error instanceof OrderError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const { menu } = await getMenu();
  return (
    <CashierOutReport
      shift={shift}
      logo={menu.settings.documentLogo || menu.settings.logo}
      branches={menu.branches}
    />
  );
}
