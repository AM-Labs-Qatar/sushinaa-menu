import { BRANCHES, configuredBranches } from '@/branches/branches';
import { minorAmount } from '@/lib/money';
import { formatOrderNumber } from '@/ordering/order-number';
import type { ShiftRecord } from '@/ordering/shifts';
import { qatarTime, receiptBranchPhone } from '@/ordering/ticket';
import { ThermalBrand, ThermalPaper } from './ThermalPaper';

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={`thermal-row${bold ? ' thermal-total' : ''}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

/**
 * 80mm thermal Cashier-Out Report matching the restaurant's printed shift
 * receipt format. Reuses ThermalPaper and ThermalBrand (logo, branch, phone).
 */
export function CashierOutReport({
  shift,
  logo,
  branches,
  embedded = false,
}: {
  shift: ShiftRecord;
  logo?: string;
  branches?: Parameters<typeof configuredBranches>[0];
  embedded?: boolean;
}) {
  const summary = shift.summary;
  if (!summary) return null;
  const branch = (branches ? configuredBranches(branches) : BRANCHES).find((b) => b.slug === shift.branchId);
  const branchName = branch?.name ?? shift.branchId;
  const branchPhone = receiptBranchPhone(shift.branchId, branches) ?? undefined;

  return (
    <ThermalPaper embedded={embedded}>
      <ThermalBrand branchName={branchName} branchPhone={branchPhone} logo={logo} />
      <p className="ticket-banner">Shift Closing Report</p>
      <hr className="thermal-rule" />
      <Row label="Cashier:" value={shift.closedBy ?? shift.openedBy} />
      <Row label="Business Date:" value={shift.businessDate} />
      <Row label="Open Time:" value={qatarTime(shift.openedAt)} />
      {shift.closedAt && <Row label="Close Time:" value={qatarTime(shift.closedAt)} />}
      <Row label="Orders:" value={String(summary.orderCount)} />
      <hr className="thermal-rule" />

      <p style={{ margin: '0 0 1.5mm', fontWeight: 700 }}>A. Cash In/Out</p>
      <Row label="- Beginning Balance" value={minorAmount(summary.openingFloatMinor)} />
      <Row label="- Total Cash Sales" value={minorAmount(summary.cashMinor)} />
      <Row label="- Total Cash In Register" value={minorAmount(summary.expectedCashMinor)} bold />
      <hr className="thermal-rule" />
      <Row
        label="- Cashier-Out (Cash)"
        value={summary.countedCashMinor != null ? minorAmount(summary.countedCashMinor) : '0.00'}
      />
      <Row
        label="- Cash Over/Short"
        value={summary.overShortMinor != null ? minorAmount(summary.overShortMinor) : '0.00'}
      />
      <Row label="- Cashier-Out (Card)" value={minorAmount(summary.cardMinor)} />
      <Row label="- Cashier-Out (Sadad)" value={minorAmount(summary.sadadPosMinor ?? 0)} />
      {summary.payAtPickupCount > 0 && (
        <Row label={`- Pay at Pickup (${summary.payAtPickupCount})`} value={minorAmount(summary.payAtPickupMinor)} />
      )}
      <Row label={`- Refunds (${summary.refundCount ?? 0})`} value={minorAmount(summary.refundMinor ?? 0)} />
      <hr className="thermal-rule" />

      <p style={{ margin: '0 0 1.5mm', fontWeight: 700 }}>Website Orders (Sadad)</p>
      <Row label={`- Sadad Website (${summary.sadadOrderCount})`} value={minorAmount(summary.sadadMinor)} />
      {summary.sadadOrders.map((item) => (
        <Row
          key={item.orderId}
          label={`  #${formatOrderNumber(item.orderNumber)}${item.reference ? ` (${item.reference})` : ''}`}
          value={minorAmount(item.totalMinor)}
        />
      ))}
      <hr className="thermal-rule" />

      <Row label="Total Sales (QAR)" value={minorAmount(summary.totalSalesMinor)} bold />
      {shift.closeNote && <p className="thermal-note">Note: {shift.closeNote}</p>}
    </ThermalPaper>
  );
}
