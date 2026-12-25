import Image from "next/image";
import { OpsIcon, type OpsIconName } from "@/components/admin/OperationsUI";
import { formatQar } from "@/lib/money";
import type { PreviewCategory, PreviewDish } from "@/app/loyalty-preview/preview-data";

const SARA_PHONE = "+974 5512 8840";
const SARA_PLATE = "Q 123456";

const NAV_GROUPS: {
  id: string;
  label: string;
  items: { id: string; label: string; icon: OpsIconName; live?: boolean }[];
}[] = [
  { id: "overview", label: "Overview", items: [{ id: "dashboard", label: "Dashboard", icon: "dashboard" }] },
  {
    id: "counter",
    label: "Counter & Kitchen",
    items: [
      { id: "new-order", label: "New order", icon: "orders" },
      { id: "orders", label: "Orders", icon: "orders", live: true },
      { id: "history", label: "Order history", icon: "history" },
    ],
  },
  {
    id: "cashier",
    label: "Cashier & Finance",
    items: [
      { id: "shifts", label: "Shifts", icon: "clock" },
      { id: "payments", label: "Payments", icon: "money" },
      { id: "voided", label: "Voided invoices", icon: "history" },
      { id: "coupons", label: "Coupons", icon: "money" },
    ],
  },
  {
    id: "catalog",
    label: "Catalog",
    items: [
      { id: "menu", label: "Menu", icon: "menu" },
      { id: "categories", label: "Categories", icon: "categories" },
    ],
  },
  {
    id: "admin",
    label: "Administration",
    items: [
      { id: "branches", label: "Branches", icon: "branches" },
      { id: "users", label: "Users", icon: "users" },
      { id: "pin", label: "Supervisor pin", icon: "users" },
      { id: "settings", label: "Settings", icon: "settings" },
      { id: "activity", label: "Activity", icon: "activity" },
    ],
  },
];

type Currency = { currencyEn: string; currencyAr: string };

function money(amount: number, currency: Currency) {
  return formatQar(amount, "en", currency);
}

function StampIcon({ filled, image }: { filled: boolean; image: string }) {
  return (
    <span className={`loyalty-stamp${filled ? " is-filled" : ""}`} aria-hidden="true">
      {filled ? <img src={image} alt="" /> : null}
    </span>
  );
}

export function StaffPunchLoopyPreview({
  logo,
  brandName,
  cart,
  catalog,
  categories,
  currency,
  reward,
}: {
  logo: string;
  brandName: string;
  cart: PreviewDish[];
  catalog: PreviewDish[];
  categories: PreviewCategory[];
  currency: Currency;
  reward: PreviewDish;
}) {
  const subtotal = cart.reduce((sum, line) => sum + line.priceQar, 0);
  const discount = reward.priceQar;
  const total = Math.max(0, subtotal - discount);

  return (
    <div className="admin loyalty-staff-punch" dir="ltr">
      <div className="admin-workspace" dir="ltr" lang="en">
        <aside className="admin-sidebar">
          <div className="ops-sidebar-brand">
            <span>
              <Image src={logo} alt="" width={48} height={48} unoptimized />
            </span>
            <div>
              <strong>{brandName}</strong>
              <small>Operations</small>
            </div>
          </div>
          <nav className="ops-sidebar-nav" aria-label="Administration navigation">
            {NAV_GROUPS.map((group) => (
              <div key={group.id} className="ops-nav-group">
                <span className="ops-sidebar-label">{group.label}</span>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={item.id === "new-order" ? "active" : undefined}
                    aria-current={item.id === "new-order" ? "page" : undefined}
                  >
                    <OpsIcon name={item.icon} />
                    <span>{item.label}</span>
                    {item.live ? (
                      <span className="ops-nav-live" aria-hidden="true">
                        Live
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="ops-sidebar-bottom">
            <button type="button">
              <OpsIcon name="menu" size={17} />
              View public menu
              <OpsIcon name="arrow" size={15} />
            </button>
          </div>
        </aside>

        <div className="admin-main">
          <header className="ops-topbar">
            <div>
              <span className="ops-breadcrumb">
                {brandName}
                <span>/</span>
                <strong>New order</strong>
              </span>
            </div>
            <div className="ops-topbar-controls">
              <label className="ops-control-field ops-global-branch">
                <OpsIcon name="branches" size={16} />
                <select aria-label="Order branch" defaultValue="down-town">
                  <option value="down-town">Down Town</option>
                </select>
              </label>
              <span className="ops-cashier-current">Cashier on shift</span>
              <button type="button" className="lang-btn">
                العربية
              </button>
            </div>
          </header>

          <main className="admin-content">
            <div className="admin-heading">
              <div>
                <h1>New order</h1>
              </div>
            </div>

            <section className="staff-punch" aria-label="Staff punch">
              <header className="staff-punch-bar">
                <div className="ops-control-field staff-punch-search">
                  <OpsIcon name="search" size={16} />
                  <input type="search" placeholder="Search menu" aria-label="Search menu" readOnly />
                </div>
                <button type="button" className="ops-quiet-button staff-punch-autoprint" aria-pressed="false">
                  Auto-print on this device
                </button>
              </header>

              <div className="staff-punch-cats" role="tablist" aria-label="Categories">
                <button type="button" role="tab" aria-selected="true">
                  All
                </button>
                {categories.map((category) => (
                  <button key={category.id} type="button" role="tab" aria-selected="false">
                    {category.name}
                  </button>
                ))}
              </div>

              <div className="staff-punch-layout">
                <div className="staff-punch-catalog">
                  {catalog.map((dish) => (
                    <button key={dish.id} type="button" className="staff-punch-dish">
                      <Image src={dish.image} alt="" width={48} height={48} />
                      <span className="staff-punch-dish-name">{dish.name}</span>
                      <span className="staff-punch-dish-price" dir="ltr">
                        {money(dish.priceQar, currency)}
                      </span>
                    </button>
                  ))}
                </div>

                <aside className="staff-punch-cart">
                  <h2>Order</h2>
                  <ul className="staff-punch-lines">
                    {cart.map((line) => (
                      <li key={line.id}>
                        <Image src={line.image} alt={line.name} width={40} height={48} />
                        <button type="button" className="staff-punch-line-edit">
                          <strong>{line.name}</strong>
                          <small>{line.meta}</small>
                        </button>
                        <div className="staff-punch-line-actions">
                          <span dir="ltr">{money(line.priceQar, currency)}</span>
                          <div className="staff-punch-stepper">
                            <button type="button" aria-label="Decrease">
                              −
                            </button>
                            <span>1</span>
                            <button type="button" aria-label="Increase">
                              +
                            </button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>

                  <label className="staff-punch-phone">
                    Customer phone
                    <input
                      value={SARA_PHONE}
                      type="tel"
                      dir="ltr"
                      readOnly
                      aria-label="Customer phone lookup"
                    />
                  </label>

                  <section className="loyalty-staff-guest" aria-label="Customer record">
                    <div className="loyalty-staff-guest-head">
                      <div>
                        <p className="loyalty-staff-guest-name">Sara</p>
                        <p className="loyalty-staff-guest-phone" dir="ltr">
                          {SARA_PHONE}
                        </p>
                      </div>
                      <span className="loyalty-guest-pill">Returning guest</span>
                    </div>
                  </section>

                  <section className="loyalty-stamp-card loyalty-staff-stamps" aria-label="Loopy Loyalty stamp card">
                    <header className="loyalty-stamp-head">
                      <div>
                        <p className="loyalty-stamp-kicker">Loopy Loyalty</p>
                        <h2>8 of 10 stamps</h2>
                      </div>
                      <p className="loyalty-stamp-note">2 stamps left</p>
                    </header>
                    <div className="loyalty-stamp-row" aria-hidden="true">
                      {Array.from({ length: 10 }, (_, index) => (
                        <StampIcon key={index} filled={index < 8} image={reward.image} />
                      ))}
                    </div>
                    <div className="loyalty-reward-row">
                      <Image src={reward.image} alt={reward.name} width={40} height={40} />
                      <div>
                        <strong>Free maki roll unlocked</strong>
                        <p>{reward.name} is ready to redeem</p>
                      </div>
                      <button type="button" className="loyalty-apply-pill" aria-pressed="true">
                        Applied
                      </button>
                    </div>
                  </section>

                  <div className="staff-punch-totals">
                    <div className="staff-punch-subtotal">
                      <span>Subtotal</span>
                      <span dir="ltr">{money(subtotal, currency)}</span>
                    </div>
                    <div className="staff-punch-discount">
                      <span>Reward applied</span>
                      <span dir="ltr">−{money(discount, currency)}</span>
                    </div>
                    <div className="staff-punch-total">
                      <span>Total</span>
                      <strong dir="ltr">{money(total, currency)}</strong>
                    </div>
                  </div>

                  <label className="staff-punch-plate">
                    Plate
                    <input value={SARA_PLATE} readOnly placeholder="Car plate" />
                  </label>

                  <button type="button" className="primary staff-punch-place">
                    Place order
                  </button>
                </aside>
              </div>
            </section>
          </main>
        </div>
      </div>
    </div>
  );
}
