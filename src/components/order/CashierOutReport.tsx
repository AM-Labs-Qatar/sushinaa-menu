import { BRANCHES, configuredBranches } from '@/branches/branches';
import { minorAmount } from '@/lib/money';
import { formatOrderNumber } from '@/ordering/order-number';
import { exceedsVarianceAlert, QAR_DENOMINATIONS, type DenominationBreakdown } from '@/ordering/shift-math';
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

function DenominationRows({ breakdown }: { breakdown: DenominationBreakdown }) {
  return (
    <>
      {QAR_DENOMINATIONS.map((face) => (
        breakdown[`${face}`] > 0 ? (
          <Row
            key={face}
            label={`  QAR ${face} x ${breakdown[`${face}`]}`}
            value={minorAmount(breakdown[`${face}`] * face * 100)}
          />
        ) : null
      ))}
    </>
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
  banner = 'Shift Closing Report',
}: {
  shift: ShiftRecord;
  logo?: string;
  branches?: Parameters<typeof configuredBranches>[0];
  embedded?: boolean;
  banner?: string;
}) {
  const summary = shift.summary;
  if (!summary) return null;
  const branch = (branches ? configuredBranches(branches) : BRANCHES).find((b) => b.slug === shift.branchId);
  const branchName = branch?.name ?? shift.branchId;
  const branchPhone = receiptBranchPhone(shift.branchId, branches) ?? undefined;

  return (
    <ThermalPaper embedded={embedded}>
      <ThermalBrand branchName={branchName} branchPhone={branchPhone} logo={logo} />
      <p className="ticket-banner">{banner}</p>
      <hr className="thermal-rule" />
      <Row label="Cashier:" value={shift.closedBy ?? shift.openedBy} />
      <Row label="Business Date:" value={shift.businessDate} />
      <Row label="Open Time:" value={qatarTime(shift.openedAt)} />
      {shift.closedAt && <Row label="Close Time:" value={qatarTime(shift.closedAt)} />}
      <Row label="Orders:" value={String(summary.orderCount)} />
      <hr className="thermal-rule" />

      <p style={{ margin: '0 0 1.5mm', fontWeight: 700 }}>A. Cash In/Out</p>
      <Row label="- Beginning Balance" value={minorAmount(summary.openingFloatMinor)} />
      {summary.openingFloatDenominations && <DenominationRows breakdown={summary.openingFloatDenominations} />}
      <Row label="- Total Cash Sales" value={minorAmount(summary.cashMinor)} />
      <Row label="- Pay In" value={minorAmount(summary.payInMinor ?? 0)} />
      <Row label="- Pay Out" value={minorAmount(summary.payOutMinor ?? 0)} />
      <Row label="- Safe Drop" value={minorAmount(summary.safeDropMinor ?? 0)} />
      {(summary.cashMovements ?? []).map((movement) => (
        <Row
          key={movement.id}
          label={`  ${movement.kind === 'pay_in' ? 'Pay in' : movement.kind === 'pay_out' ? 'Pay out' : 'Safe drop'}${movement.voidedAt ? ' (voided)' : ''}: ${movement.reason}`}
          value={minorAmount(movement.amountMinor)}
        />
      ))}
      <Row label="- Total Cash In Register" value={minorAmount(summary.expectedCashMinor)} bold />
      <hr className="thermal-rule" />
      <Row
        label="- Cashier-Out (Cash)"
        value={summary.countedCashMinor != null ? minorAmount(summary.countedCashMinor) : '-'}
      />
      {summary.countedDenominations && <DenominationRows breakdown={summary.countedDenominations} />}
      <Row
        label="- Cash Over/Short"
        value={summary.overShortMinor != null ? minorAmount(summary.overShortMinor) : '-'}
      />
      <Row label="- Cashier-Out (Card)" value={minorAmount(summary.cardMinor)} />
      {summary.countedCardMinor != null && (
        <>
          <Row label="- Card Terminal Count" value={minorAmount(summary.countedCardMinor)} />
          <Row
            label="- Card Over/Short"
            value={summary.cardOverShortMinor != null ? minorAmount(summary.cardOverShortMinor) : '0.00'}
          />
        </>
      )}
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
      {exceedsVarianceAlert(summary.overShortMinor, summary.cardOverShortMinor, summary.varianceAlertMinor) && (
        <p className="thermal-note">Over threshold</p>
      )}
      {shift.closeNote && <p className="thermal-note">Note: {shift.closeNote}</p>}
    </ThermalPaper>
  );
}
