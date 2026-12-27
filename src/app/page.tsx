import { BranchPicker } from "@/components/branch/BranchPicker";
import { MenuFeed } from "@/components/menu/MenuFeed";
import { MenuProvider } from "@/cms/context";
import { getMenu } from "@/cms/repository";
import { publicMenu } from "@/cms/schema";
import { requestLang } from "@/i18n/request-lang";
import { pageMeta } from "@/lib/page-meta";
import { currentStorefront } from "@/storefront/server";
import "./order/order.css";

type Props = { searchParams: Promise<{ pick?: string | string[] }> };

// The menu host opens the menu straight away: every branch shares one browse catalog.
// The order host keeps the picker so a pickup order always goes to the right kitchen.
// ?pick=1 (the header's branch link) always shows the picker. A branch address such as /al-thumama still opens that branch.
async function opensMenu(searchParams: Props["searchParams"]) {
  const [storefront, { pick }] = await Promise.all([
    currentStorefront(),
    searchParams,
  ]);
  return storefront.mode === "menu" && pick === undefined;
}

export async function generateMetadata({ searchParams }: Props) {
  if (await opensMenu(searchParams))
    return pageMeta(
      (t) => t.menu,
      (t) => t.menuBlurb,
      "",
    );
  const lang = await requestLang();
  return pageMeta(
    (t) => `${lang === "ar" ? "اختر فرعك" : "Choose your branch"} · ${t.brand}`,
    (t) => t.menuBlurb,
    "",
  );
}

export default async function Home({ searchParams }: Props) {
  if (!(await opensMenu(searchParams))) return <BranchPicker />;
  const { menu } = await getMenu();
  return (
    <div className="app-lock">
      <MenuProvider menu={publicMenu(menu, "menu")}>
        <MenuFeed />
      </MenuProvider>
    </div>
  );
}
