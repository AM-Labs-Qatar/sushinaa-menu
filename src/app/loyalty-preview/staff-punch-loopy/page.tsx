import { StaffPunchLoopyPreview } from "@/components/loyalty-preview/StaffPunchLoopyPreview";
import { loadLoyaltyPreview } from "../preview-data";
import "../../admin/admin.css";
import "../../admin/operations.css";

export const dynamic = "force-dynamic";

export default async function LoyaltyStaffPunchLoopyPage() {
  const preview = await loadLoyaltyPreview();
  const reward = preview.rewards.find((dish) => dish.id === "cheese-roll") ?? preview.rewards[0];
  return (
    <StaffPunchLoopyPreview
      logo={preview.logo}
      brandName={preview.brandName}
      cart={preview.cart}
      catalog={preview.catalog}
      categories={preview.categories}
      currency={preview.currency}
      reward={reward}
    />
  );
}
