export const COUPON_LINK_PARAM = 'coupon';
export const COUPON_LINK_STORAGE_KEY = 'sushinaa-coupon';
export const MANUAL_CODE = /^[A-Z0-9]{4,16}$/;

export function normalizeCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

export function couponLink(code: string): string {
  return `https://order.sushinaa.qa/?${COUPON_LINK_PARAM}=${encodeURIComponent(code)}`;
}

/** The code in a shared link, normalised, or null when the URL carries none worth trying. */
export function couponFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get(COUPON_LINK_PARAM);
  if (!raw) return null;
  const code = normalizeCode(raw);
  return MANUAL_CODE.test(code) ? code : null;
}
