"use client";

import Image from "next/image";
import { CollectionDetailsForm } from "@/components/checkout/CollectionDetailsForm";
import { CarBrandLogo } from "@/components/checkout/CarBrandPicker";
import { findCarBrand, carBrandName } from "@/ordering/car-brands";
import { formatQar } from "@/lib/money";
import type { Customer } from "@/ordering/checkout/validation";
import type { PreviewDish } from "@/app/loyalty-preview/preview-data";

const SARA: Customer = {
  name: "Sara",
  phone: "97455128840",
  plate: "Q123456",
  brand: "lexus",
  colour: "",
  car: "",
  instructions: "",
};

type Currency = { currencyEn: string; currencyAr: string };

function money(amount: number, currency: Currency) {
  return formatQar(amount, "en", currency);
}

function OrderSummary({
  cart,
  currency,
  discountQar = 0,
}: {
  cart: PreviewDish[];
  currency: Currency;
  discountQar?: number;
}) {
  const subtotal = cart.reduce((sum, line) => sum + line.priceQar, 0);
  const total = Math.max(0, subtotal - discountQar);
  return (
    <section className="loyalty-order" aria-label="Your order">
      <header className="loyalty-order-head">
        <h2>Your order</h2>
        <span>{cart.length} items</span>
      </header>
      <ul className="checkout-lines">
        {cart.map((line) => (
          <li key={line.id}>
            <Image src={line.image} alt={line.name} width={56} height={70} />
            <div className="checkout-line-info">
              <strong>{line.name}</strong>
              <p>{line.meta}</p>
              <span className="checkout-line-price">{money(line.priceQar, currency)}</span>
            </div>
          </li>
        ))}
      </ul>
      {discountQar > 0 ? (
        <p className="loyalty-order-discount">
          <span>Reward applied</span>
          <span>−{money(discountQar, currency)}</span>
        </p>
      ) : null}
      <p className="loyalty-order-total">
        <span>Total</span>
        <strong>{money(total, currency)}</strong>
      </p>
    </section>
  );
}

function PayBar({ label }: { label: string }) {
  return (
    <div className="checkout-step-action loyalty-pay-bar">
      <button type="button" className="checkout-primary">
        {label}
        <span className="forward-arrow" aria-hidden="true">
          →
        </span>
      </button>
    </div>
  );
}

export function CheckoutReturningPreview({
  logo,
  cart,
  currency,
}: {
  logo: string;
  cart: PreviewDish[];
  currency: Currency;
}) {
  const total = cart.reduce((sum, line) => sum + line.priceQar, 0);
  return (
    <div className="ordering-page loyalty-checkout" data-step="details">
      <header className="ordering-header">
        <span className="ordering-logo">
          <Image src={logo} width={59} height={55} alt="Sushinaa" unoptimized />
        </span>
        <span className="loyalty-guest-pill">Welcome back, Sara</span>
      </header>
      <main className="checkout-main has-step-action loyalty-checkout-main">
        <p className="loyalty-saved-pill">Saved details</p>
        <h1>Collection details</h1>
        <p className="checkout-branch">
          Pickup <strong>Down Town</strong>
        </p>
        <CollectionDetailsForm
          initial={SARA}
          lang="en"
          text={(en) => en}
          onDraft={() => undefined}
          onValid={() => undefined}
        />
        <OrderSummary cart={cart} currency={currency} />
      </main>
      <PayBar label={`Pay ${money(total, currency)}`} />
    </div>
  );
}

function StampIcon({ filled, image }: { filled: boolean; image: string }) {
  return (
    <span className={`loyalty-stamp${filled ? " is-filled" : ""}`} aria-hidden="true">
      {filled ? <img src={image} alt="" /> : null}
    </span>
  );
}

export function CheckoutLoopyPreview({
  logo,
  cart,
  currency,
  reward,
}: {
  logo: string;
  cart: PreviewDish[];
  currency: Currency;
  reward: PreviewDish;
}) {
  const brand = findCarBrand(SARA.brand);
  const subtotal = cart.reduce((sum, line) => sum + line.priceQar, 0);
  const discount = reward.priceQar;
  const total = Math.max(0, subtotal - discount);
  return (
    <div className="ordering-page loyalty-checkout" data-step="review">
      <header className="ordering-header">
        <span className="ordering-logo">
          <Image src={logo} width={59} height={55} alt="Sushinaa" unoptimized />
        </span>
        <span className="loyalty-guest-pill">Welcome back, Sara</span>
      </header>
      <main className="checkout-main has-step-action loyalty-checkout-main">
        <h1>Review your order</h1>
        <p className="checkout-branch">
          Pickup <strong>Down Town</strong>
        </p>

        <section className="loyalty-saved-card" aria-label="Saved collection details">
          <p className="loyalty-saved-name">Sara</p>
          <p className="loyalty-saved-phone" dir="ltr">
            +974 5512 8840
          </p>
          <div className="loyalty-saved-car">
            <CarBrandLogo brand={brand} />
            <span>{carBrandName(SARA.brand, "en")}</span>
            <span className="loyalty-plate-chip">Q 123456</span>
          </div>
        </section>

        <section className="loyalty-stamp-card" aria-label="Loopy Loyalty stamp card">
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
            <Image src={reward.image} alt={reward.name} width={48} height={48} />
            <div>
              <strong>Free maki roll unlocked</strong>
              <p>{reward.name} is ready to redeem</p>
            </div>
            <button type="button" className="loyalty-apply-pill" aria-pressed="true">
              Applied
            </button>
          </div>
        </section>

        <OrderSummary cart={cart} currency={currency} discountQar={discount} />
      </main>
      <PayBar label={`Pay ${money(total, currency)}`} />
    </div>
  );
}
