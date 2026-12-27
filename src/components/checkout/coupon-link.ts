import {
  COUPON_LINK_PARAM,
  COUPON_LINK_STORAGE_KEY,
  couponFromSearch,
  normalizeCode,
} from "@/ordering/coupons/link";

/** Keeps a shared link's ?coupon= code for this tab and drops it from the address bar. */
export function rememberCouponFromUrl() {
  try {
    const code = couponFromSearch(window.location.search);
    if (!code) return;
    sessionStorage.setItem(COUPON_LINK_STORAGE_KEY, code);
    const url = new URL(window.location.href);
    url.searchParams.delete(COUPON_LINK_PARAM);
    window.history.replaceState(
      window.history.state,
      "",
      url.pathname + url.search + url.hash,
    );
  } catch {
    /* Storage unavailable: the guest can still type the code. */
  }
}

export function rememberedCoupon(): string | null {
  try {
    return sessionStorage.getItem(COUPON_LINK_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberCoupon(code: string) {
  try {
    sessionStorage.setItem(COUPON_LINK_STORAGE_KEY, normalizeCode(code));
  } catch {
    /* Kept in memory only. */
  }
}

export function forgetRememberedCoupon() {
  try {
    sessionStorage.removeItem(COUPON_LINK_STORAGE_KEY);
  } catch {
    /* Nothing stored. */
  }
}
