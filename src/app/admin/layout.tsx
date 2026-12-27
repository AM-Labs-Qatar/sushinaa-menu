import type { Metadata } from "next";
import { headers } from "next/headers";
import "./admin.css";
import "./operations.css";
import { Notices } from "@/components/admin/Notices";
import { ADMIN_PWA_ICONS, isAdminHost } from "@/pwa/manifest";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const adminHost = isAdminHost(host);

  return {
    title: "Sushinaa Admin",
    applicationName: "Sushinaa Admin",
    robots: { index: false, follow: false },
    icons: ADMIN_PWA_ICONS,
    manifest: adminHost
      ? "/manifest.webmanifest"
      : "/admin-manifest.webmanifest",
    appleWebApp: {
      title: "Sushinaa Admin",
      statusBarStyle: "black-translucent",
    },
  };
}
export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="admin" dir="ltr">
      <Notices>{children}</Notices>
    </div>
  );
}
