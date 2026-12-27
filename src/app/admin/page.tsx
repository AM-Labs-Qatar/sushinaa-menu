import { redirect } from "next/navigation";
import { currentStaff, needsBranchSelection } from "@/cms/auth";
import { readMenu } from "@/cms/repository";
import { Admin } from "@/components/admin/Admin";
export const dynamic = "force-dynamic";
export default async function AdminPage() {
  const staff = await currentStaff();
  if (!staff) redirect("/admin/login");
  if (needsBranchSelection(staff)) redirect("/admin/select-branch");
  return (
    <Admin
      initial={await readMenu()}
      role={staff.role}
      branchId={
        staff.branchScope.kind === "branch"
          ? staff.branchScope.branchId
          : undefined
      }
    />
  );
}
