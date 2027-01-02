import { qatarBusinessDate } from './shift-math';

export function previousCompletedBusinessMonth(now = new Date()): string {
  const today = qatarBusinessDate(now.toISOString());
  const [year, month] = today.split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export function currentBusinessMonth(now = new Date()): string {
  return qatarBusinessDate(now.toISOString()).slice(0, 7);
}
