import { redirect } from "next/navigation";
import { currentStaff } from "@/cms/auth";
import { SelectBranch } from "@/components/admin/SelectBranch";

export const dynamic = "force-dynamic";

export default async function SelectBranchPage() {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (staff.role !== "branch_staff") redirect("/admin");
  if (staff.branchScope.kind === "branch") redirect("/admin");
  if (staff.allowedBranches.length === 0) redirect("/admin/login");
  return <SelectBranch branches={staff.allowedBranches} />;
}
