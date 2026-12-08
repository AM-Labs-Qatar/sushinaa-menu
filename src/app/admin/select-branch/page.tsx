import { redirect } from "next/navigation";
import { currentStaff, needsBranchSelection } from "@/cms/auth";
import { SelectBranch } from "@/components/admin/SelectBranch";

export const dynamic = "force-dynamic";

export default async function SelectBranchPage() {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (!needsBranchSelection(staff)) redirect("/admin");
  return <SelectBranch branches={staff.allowedBranches} />;
}
