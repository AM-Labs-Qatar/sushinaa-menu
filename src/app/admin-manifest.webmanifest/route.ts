import { headers } from "next/headers";
import { getMenu } from "@/cms/repository";
import { strings } from "@/i18n/copy";
import { requestLang } from "@/i18n/request-lang";
import { buildPwaManifest, isAdminHost } from "@/pwa/manifest";

export const dynamic = "force-dynamic";

export async function GET() {
  const { menu } = await getMenu();
  const lang = await requestLang();
  const brand = strings(lang, menu.copy).brand;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const adminHost = isAdminHost(host);

  const payload = buildPwaManifest({
    surface: "admin",
    lang,
    brand,
    startUrl: adminHost ? "/" : "/admin",
    scope: adminHost ? "/" : "/admin",
  });

  return new Response(JSON.stringify(payload), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
