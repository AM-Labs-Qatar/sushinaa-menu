import { CheckoutLoopyPreview } from "@/components/loyalty-preview/CheckoutPreview";
import { loadLoyaltyPreview } from "../preview-data";

export const dynamic = "force-dynamic";

export default async function LoyaltyCheckoutLoopyPage() {
  const preview = await loadLoyaltyPreview();
  const reward = preview.rewards.find((dish) => dish.id === "cheese-roll") ?? preview.rewards[0];
  return (
    <CheckoutLoopyPreview
      logo={preview.logo}
      cart={preview.cart}
      currency={preview.currency}
      reward={reward}
    />
  );
}
