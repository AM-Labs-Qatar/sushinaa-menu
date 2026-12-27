import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { getMenu } from "@/cms/repository";
import { strings } from "@/i18n/copy";
import { requestLang } from "@/i18n/request-lang";
import { buildPwaManifest, isAdminHost } from "@/pwa/manifest";
import { currentStorefront } from "@/storefront/server";

export const dynamic = "force-dynamic";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const { menu } = await getMenu();
  const lang = await requestLang();
  const brand = strings(lang, menu.copy).brand;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");

  if (isAdminHost(host)) {
    return buildPwaManifest({
      surface: "admin",
      lang,
      brand,
      startUrl: "/",
      scope: "/",
    });
  }

  const storefront = await currentStorefront();
  return buildPwaManifest({
    surface: storefront.mode,
    lang,
    brand,
    startUrl: "/",
    scope: "/",
  });
}
