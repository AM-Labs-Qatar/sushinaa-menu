/** Kitchen / packing / settlement copy labels on thermal tickets. */

export const KITCHEN_COPY_ROLES = ['kitchen', 'packing'] as const;
export type KitchenCopyRole = (typeof KITCHEN_COPY_ROLES)[number];

export function isKitchenCopyRole(value: unknown): value is KitchenCopyRole {
  return value === 'kitchen' || value === 'packing';
}

/** Banner text for Copy 1 (kitchen) and Copy 2 (packing bag). */
export function kitchenCopyBanner(role: KitchenCopyRole): string {
  if (role === 'kitchen') return 'Copy 1 · Kitchen / Chef';
  return 'Copy 2 · Packing / Customer Bag';
}

export const SETTLEMENT_COPY_BANNER = 'Copy 3 · Restaurant payment reference';

/** Counter payment labels on the settlement receipt. */
export function settlementMethodLabel(method: string): string {
  if (method === 'cash') return 'Cash';
  if (method === 'card') return 'Card';
  if (method === 'split') return 'Split';
  if (method === 'sadad_app') return 'Other';
  return method;
}
