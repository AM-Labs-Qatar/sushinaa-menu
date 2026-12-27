import { notFound, redirect } from "next/navigation";
import { getMenu } from "@/cms/repository";
import { currentStaff, needsBranchSelection } from "@/cms/auth";
import { SettlementReceipt } from "@/components/order/SettlementReceipt";
import { OrderError } from "@/ordering/http";
import { loadTicket } from "@/ordering/printing";
import { storedEdits } from "@/ordering/order-edits";
import { orderTenders } from "@/ordering/counter-tender-settle";
import {
  settlementReceiptModel,
  type SettlementReceiptModel,
} from "@/ordering/settlement-receipt";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    received?: string | string[];
    change?: string | string[];
  }>;
};

function optionalMinor(raw: string | string[] | undefined): number | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

export default async function SettlementReceiptPage({
  params,
  searchParams,
}: Props) {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (needsBranchSelection(staff)) redirect("/admin/select-branch");
  const { menu } = await getMenu();
  let model: SettlementReceiptModel;
  try {
    const id = (await params).id;
    const row = await loadTicket(staff.branchScope, id);
    if (!row.paid_at) notFound();
    const sp = await searchParams;
    model = settlementReceiptModel(
      row,
      await storedEdits(id),
      await orderTenders(id),
      {
        receivedMinor: optionalMinor(sp.received),
        changeMinor: optionalMinor(sp.change),
      },
      menu.branches,
    );
  } catch (error) {
    if (error instanceof OrderError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  return (
    <SettlementReceipt
      model={model}
      logo={menu.settings.documentLogo || menu.settings.logo}
    />
  );
}
