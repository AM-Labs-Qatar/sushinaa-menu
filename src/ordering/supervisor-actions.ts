/**
 * Supervisor PIN actions. Kept in a dependency-free module on purpose:
 * contracts.ts validates the verify body against this list, and contracts
 * must only import pure modules (a db import here would capture
 * CMS_DATABASE_URL before test harnesses set it).
 */
export const SUPERVISOR_PIN_ACTIONS = [
  'discount',
  'cancel',
  'edit_order',
  'view_all_branches',
  'menu_edit',
  'coupon_generate',
  'refund',
  'void_completed',
  'cash_movement',
] as const;
export type SupervisorPinAction = (typeof SUPERVISOR_PIN_ACTIONS)[number];
