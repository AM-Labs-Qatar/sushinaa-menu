import { notFound, redirect } from "next/navigation";
import { getMenu } from "@/cms/repository";
import { currentStaff, needsBranchSelection } from "@/cms/auth";
import { Ticket } from "@/components/order/Ticket";
import { OrderError } from "@/ordering/http";
import { isKitchenCopyRole } from "@/ordering/print-copies";
import { loadTicket } from "@/ordering/printing";
import { storedEdits } from "@/ordering/order-edits";
import { ticketModel } from "@/ordering/ticket";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ copy?: string | string[] }>;
};

export default async function TicketPage({ params, searchParams }: Props) {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (needsBranchSelection(staff)) redirect("/admin/select-branch");
  let model;
  try {
    const id = (await params).id;
    const row = await loadTicket(staff.branchScope, id);
    model = ticketModel(row, await storedEdits(id));
  } catch (error) {
    if (error instanceof OrderError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const rawCopy = (await searchParams).copy;
  const copyValue = Array.isArray(rawCopy) ? rawCopy[0] : rawCopy;
  const copyRole = isKitchenCopyRole(copyValue) ? copyValue : undefined;
  const { menu } = await getMenu();
  return (
    <Ticket
      model={model}
      logo={menu.settings.documentLogo || menu.settings.logo}
      copyRole={copyRole}
    />
  );
}
