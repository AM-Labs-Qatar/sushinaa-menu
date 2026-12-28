import type { Lang } from '@/i18n/localize';
import { formatOrderNumber } from '@/ordering/order-number';

export function staffOrderRef(
  orderNumber: number | null | undefined,
  paymentReference: string | null | undefined,
  fallbackId: string | null | undefined,
  lang: Lang = 'en',
) {
  const kitchen = orderNumber != null ? `#${formatOrderNumber(orderNumber)}` : null;
  const sadad = paymentReference
    ? `${lang === 'ar' ? 'سداد' : 'Sadad'} ${paymentReference}`
    : null;
  if (kitchen && sadad) return `${kitchen} · ${sadad}`;
  return kitchen ?? sadad ?? fallbackId ?? '—';
}
