import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../order/order.css";
import "./loyalty-preview.css";

export const metadata: Metadata = {
  title: "Sushinaa loyalty preview",
  robots: { index: false, follow: false },
};

export default function LoyaltyPreviewLayout({ children }: { children: ReactNode }) {
  return children;
}
