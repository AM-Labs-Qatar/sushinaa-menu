import { notFound, redirect } from "next/navigation";
import { currentStaff } from "@/cms/auth";
import { getMenu } from "@/cms/repository";
import { DayClosingReport } from "@/components/order/DayClosingReport";
import { OrderError } from "@/ordering/http";
import { getClosedBusinessDay } from "@/ordering/shifts";

export const dynamic = "force-dynamic";

export default async function BusinessDayReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (staff.role !== "admin") redirect("/admin");

  let day;
  try {
    day = await getClosedBusinessDay(staff.role, (await params).id);
  } catch (error) {
    if (error instanceof OrderError && error.code === "NOT_FOUND") notFound();
    throw error;
  }

  const { menu } = await getMenu();
  return (
    <DayClosingReport
      day={day}
      logo={menu.settings.documentLogo || menu.settings.logo}
      branches={menu.branches}
    />
  );
}
