import { BRANCHES } from '@/branches/branches';
import { exceedsVarianceAlert, type DaySummary } from './shift-math';
import type { BusinessDayClose } from './shifts';
import { loadPosShiftSettings } from './shift-settings';

export type DayEmailStatus = 'sent' | 'skipped' | 'failed';

function money(minor: number) {
  return (minor / 100).toFixed(2);
}

function dayBranchName(branchId: string) {
  return BRANCHES.find((item) => item.slug === branchId)?.name ?? branchId;
}

function sumCashTotals(summary: DaySummary): { expectedCashMinor: number | null; countedCashMinor: number | null } {
  if (summary.shifts.length === 0) return { expectedCashMinor: null, countedCashMinor: null };
  const allCounted = summary.shifts.every((shift) => shift.countedCashMinor != null);
  const allReconciled = summary.shifts.every((shift) => shift.countedCashMinor != null && shift.overShortMinor != null);
  return {
    countedCashMinor: allCounted
      ? summary.shifts.reduce((sum, shift) => sum + (shift.countedCashMinor ?? 0), 0)
      : null,
    expectedCashMinor: allReconciled
      ? summary.shifts.reduce((sum, shift) => sum + ((shift.countedCashMinor ?? 0) - (shift.overShortMinor ?? 0)), 0)
      : null,
  };
}

export function ownerDayEmailSubject(day: BusinessDayClose): string {
  return `Day closing ${dayBranchName(day.branchId)} ${day.businessDate}`;
}

export function ownerDayEmailText(day: BusinessDayClose): string {
  const branch = dayBranchName(day.branchId);
  const summary: DaySummary = day.summary;
  const { expectedCashMinor, countedCashMinor } = sumCashTotals(summary);
  const lines = [
    `Branch: ${branch}`,
    `Business date: ${day.businessDate}`,
    `Closed by: ${day.closedBy}`,
    `Shifts: ${summary.shiftCount}`,
    `Orders: ${summary.orderCount}`,
    `Total sales: ${money(summary.totalSalesMinor)} QAR`,
    `Cash sales: ${money(summary.cashMinor)} QAR`,
    `Card sales: ${money(summary.cardMinor)} QAR`,
    `Sadad POS: ${money(summary.sadadPosMinor)} QAR`,
    `Website (Sadad): ${money(summary.sadadMinor)} QAR`,
    `Pay at pickup: ${money(summary.payAtPickupMinor)} QAR`,
    `Refunds: ${money(summary.refundMinor)} QAR`,
    `Pay in: ${money(summary.payInMinor)} QAR`,
    `Pay out: ${money(summary.payOutMinor)} QAR`,
    `Safe drop: ${money(summary.safeDropMinor)} QAR`,
    `Expected cash: ${expectedCashMinor == null ? 'n/a' : `${money(expectedCashMinor)} QAR`}`,
    `Counted cash: ${countedCashMinor == null ? 'n/a' : `${money(countedCashMinor)} QAR`}`,
    `Open orders at close: ${summary.openOrderCount}`,
    `Unpaid orders at close: ${summary.unpaidOrderCount}`,
    '',
    'Shifts:',
  ];
  for (const shift of summary.shifts) {
    const flagged = exceedsVarianceAlert(shift.overShortMinor, shift.cardOverShortMinor, summary.varianceAlertMinor);
    const shiftExpected = shift.countedCashMinor != null && shift.overShortMinor != null
      ? money(shift.countedCashMinor - shift.overShortMinor)
      : 'n/a';
    const shiftCounted = shift.countedCashMinor == null ? 'n/a' : money(shift.countedCashMinor);
    lines.push(
      `- ${shift.closedBy ?? shift.openedBy}: expected cash ${shiftExpected} QAR, counted cash ${shiftCounted} QAR, cash over/short ${shift.overShortMinor == null ? 'n/a' : money(shift.overShortMinor)} QAR, card over/short ${shift.cardOverShortMinor == null ? 'n/a' : money(shift.cardOverShortMinor)} QAR${flagged ? ', over threshold' : ''}`,
    );
  }
  return lines.join('\n');
}

export async function sendOwnerDayCloseEmail(day: BusinessDayClose): Promise<{ status: DayEmailStatus; detail: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? '';
  const from = process.env.REPORT_EMAIL_FROM?.trim() ?? '';
  const settings = await loadPosShiftSettings();
  if (!apiKey || !from || settings.ownerEmails.length === 0) {
    return { status: 'skipped', detail: 'Email is not configured' };
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: settings.ownerEmails,
        subject: ownerDayEmailSubject(day),
        text: ownerDayEmailText(day),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { status: 'failed', detail: `Provider returned ${response.status}` };
    return { status: 'sent', detail: 'Sent' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Send failed';
    return { status: 'failed', detail: detail.slice(0, 200) };
  }
}
