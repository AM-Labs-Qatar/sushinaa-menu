import { MenuProvider } from "@/cms/context";
import { MenuFeed } from "@/components/menu/MenuFeed";
import { OtpPreview } from "@/components/loyalty-preview/OtpPreview";
import { loadLoyaltyPreview } from "../preview-data";

export const dynamic = "force-dynamic";

export default async function LoyaltyOtpPreviewPage() {
  const { menu } = await loadLoyaltyPreview();
  return (
    <MenuProvider menu={menu}>
      <div className="app-lock loyalty-otp-stage">
        <MenuFeed branch="Down Town" />
        <OtpPreview />
      </div>
    </MenuProvider>
  );
}
