import { CheckoutReturningPreview } from "@/components/loyalty-preview/CheckoutPreview";
import { loadLoyaltyPreview } from "../preview-data";

export const dynamic = "force-dynamic";

export default async function LoyaltyCheckoutReturningPage() {
  const preview = await loadLoyaltyPreview();
  return (
    <CheckoutReturningPreview
      logo={preview.logo}
      cart={preview.cart}
      currency={preview.currency}
    />
  );
}
