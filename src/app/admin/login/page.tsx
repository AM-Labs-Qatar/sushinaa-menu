import { redirect } from "next/navigation";
import { currentStaff, needsBranchSelection } from "@/cms/auth";
import { Login } from "@/components/admin/Login";
export default async function LoginPage() {
  const staff = await currentStaff();
  if (staff) {
    if (needsBranchSelection(staff)) redirect("/admin/select-branch");
    redirect("/admin");
  }
  return <Login />;
}
