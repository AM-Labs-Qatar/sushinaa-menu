"use client";

import Image from "next/image";
import type { PreviewDish } from "@/app/loyalty-preview/preview-data";

const NAV = [
  { id: "home", label: "Home" },
  { id: "menu", label: "Menu" },
  { id: "rewards", label: "Rewards" },
  { id: "orders", label: "Orders" },
] as const;

function NavIcon({ id }: { id: (typeof NAV)[number]["id"] }) {
  if (id === "home") {
    return (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
        <path d="M4 11.5 12 5l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1v-8.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === "menu") {
    return (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
        <path d="M5 7h14M5 12h14M5 17h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === "rewards") {
    return (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
        <path d="M12 3.8 14.2 9l5.6.4-4.3 3.6 1.4 5.4L12 15.8 7.1 18.4l1.4-5.4L4.2 9.4 9.8 9 12 3.8Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
      <path d="M7 4.5h10A1.5 1.5 0 0 1 18.5 6v13l-6.5-3-6.5 3V6A1.5 1.5 0 0 1 7 4.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

const REWARD_COSTS = [400, 550, 800] as const;

const DISCOUNTS = [
  { title: "Weekday pickup", detail: "15 Qar off car collection before 5 pm", tag: "Ready" },
  { title: "Gold member roll", detail: "A complimentary cheese maki on your next visit", tag: "Member" },
] as const;

export function LoyaltyAppPreview({
  logo,
  rewards,
}: {
  logo: string;
  rewards: PreviewDish[];
}) {
  return (
    <div className="loyalty-app">
      <header className="loyalty-app-header">
        <Image src={logo} width={52} height={48} alt="Sushinaa" unoptimized />
        <div>
          <p className="loyalty-app-hello">Welcome back, Sara</p>
          <p className="loyalty-app-sub">Your rewards are ready when you are</p>
        </div>
      </header>

      <section className="loyalty-gold-card" aria-label="Gold Member card">
        <div className="loyalty-gold-top">
          <p className="loyalty-gold-tier">Gold Member</p>
          <p className="loyalty-gold-points">1,450 pts</p>
        </div>
        <p className="loyalty-gold-next">550 pts to Platinum</p>
        <div className="loyalty-gold-track" aria-hidden="true">
          <span className="loyalty-gold-fill" />
        </div>
        <p className="loyalty-gold-scale">
          <span>Gold</span>
          <span>Platinum</span>
        </p>
      </section>

      <section className="loyalty-app-section" aria-labelledby="loyalty-rewards-title">
        <h1 id="loyalty-rewards-title">Redeemable rewards</h1>
        <ul className="loyalty-reward-list">
          {rewards.map((dish, index) => (
            <li key={dish.id}>
              <Image src={dish.image} alt={dish.name} width={64} height={80} />
              <div>
                <strong>{dish.name}</strong>
                <p>{dish.meta}</p>
              </div>
              <span className="loyalty-points-pill">{REWARD_COSTS[index]} pts</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="loyalty-app-section" aria-labelledby="loyalty-discounts-title">
        <h2 id="loyalty-discounts-title">Available discounts</h2>
        <ul className="loyalty-discount-list">
          {DISCOUNTS.map((item) => (
            <li key={item.title}>
              <div>
                <strong>{item.title}</strong>
                <p>{item.detail}</p>
              </div>
              <span className="loyalty-discount-tag">{item.tag}</span>
            </li>
          ))}
        </ul>
      </section>

      <nav className="loyalty-app-nav" aria-label="Loyalty app">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className={item.id === "rewards" ? "is-active" : undefined}
            aria-current={item.id === "rewards" ? "page" : undefined}
          >
            <NavIcon id={item.id} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
