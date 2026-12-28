import { LoyaltyAppPreview } from "@/components/loyalty-preview/LoyaltyAppPreview";
import { loadLoyaltyPreview } from "../preview-data";

export const dynamic = "force-dynamic";

export default async function LoyaltyAppPreviewPage() {
  const preview = await loadLoyaltyPreview();
  return <LoyaltyAppPreview logo={preview.logo} rewards={preview.rewards.slice(0, 3)} />;
}
