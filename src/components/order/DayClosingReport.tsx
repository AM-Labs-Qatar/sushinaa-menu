import { BRANCHES, configuredBranches } from '@/branches/branches';
import { minorAmount } from '@/lib/money';
import { exceedsVarianceAlert, QAR_DENOMINATIONS, type DenominationBreakdown } from '@/ordering/shift-math';
import type { BusinessDayClose } from '@/ordering/shifts';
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

export function DayClosingReport({
  day,
  logo,
  branches,
  embedded = false,
  banner = 'Final Day Closing Report',
}: {
  day: BusinessDayClose;
  logo?: string;
  branches?: Parameters<typeof configuredBranches>[0];
  embedded?: boolean;
  banner?: string;
}) {
  const summary = day.summary;
  const branch = (branches ? configuredBranches(branches) : BRANCHES).find((b) => b.slug === day.branchId);
  const branchName = branch?.name ?? day.branchId;
  const branchPhone = receiptBranchPhone(day.branchId, branches) ?? undefined;

  return (
    <ThermalPaper embedded={embedded}>
      <ThermalBrand branchName={branchName} branchPhone={branchPhone} logo={logo} />
      <p className="ticket-banner">{banner}</p>
      <hr className="thermal-rule" />
      <Row label="Closed By:" value={day.closedBy} />
      <Row label="Business Date:" value={day.businessDate} />
      <Row label="Close Time:" value={qatarTime(day.closedAt)} />
      <Row label="Shifts:" value={String(summary.shiftCount)} />
      <Row label="Orders:" value={String(summary.orderCount)} />
      <hr className="thermal-rule" />

      <p style={{ margin: '0 0 1.5mm', fontWeight: 700 }}>Day Totals</p>
      <Row label="- Cash Sales" value={minorAmount(summary.cashMinor)} />
      <Row label="- Pay In" value={minorAmount(summary.payInMinor ?? 0)} />
      <Row label="- Pay Out" value={minorAmount(summary.payOutMinor ?? 0)} />
      <Row label="- Safe Drop" value={minorAmount(summary.safeDropMinor ?? 0)} />
      <Row label="- Card Sales" value={minorAmount(summary.cardMinor)} />
      {summary.countedCardMinor != null && (
        <>
          <Row label="- Card Terminal Count" value={minorAmount(summary.countedCardMinor)} />
          <Row
            label="- Card Over/Short"
            value={summary.cardOverShortMinor != null ? minorAmount(summary.cardOverShortMinor) : '0.00'}
          />
        </>
      )}
      <Row label="- Sadad POS" value={minorAmount(summary.sadadPosMinor)} />
      <Row label="- Website (Sadad)" value={minorAmount(summary.sadadMinor)} />
      {summary.payAtPickupMinor > 0 && (
        <Row label="- Pay at Pickup" value={minorAmount(summary.payAtPickupMinor)} />
      )}
      <Row label={`- Refunds (${summary.refundCount})`} value={minorAmount(summary.refundMinor)} />
      <Row label="Total Sales (QAR)" value={minorAmount(summary.totalSalesMinor)} bold />
      <hr className="thermal-rule" />

      <p style={{ margin: '0 0 1.5mm', fontWeight: 700 }}>Per Shift</p>
      {summary.shifts.map((shift, index) => (
        <div key={shift.id}>
          <p style={{ margin: '1.5mm 0', fontWeight: 700 }}>
            Shift {index + 1} ({shift.closedBy ?? shift.openedBy})
          </p>
          <Row label="- Open" value={qatarTime(shift.openedAt)} />
          {shift.closedAt && <Row label="- Close" value={qatarTime(shift.closedAt)} />}
          <Row label="- Opening Float" value={minorAmount(shift.openingFloatMinor)} />
          {shift.openingFloatDenominations && <DenominationRows breakdown={shift.openingFloatDenominations} />}
          <Row
            label="- Counted Cash"
            value={shift.countedCashMinor != null ? minorAmount(shift.countedCashMinor) : '0.00'}
          />
          {shift.countedDenominations && <DenominationRows breakdown={shift.countedDenominations} />}
          <Row
            label="- Over/Short"
            value={shift.overShortMinor != null ? minorAmount(shift.overShortMinor) : '0.00'}
          />
          <Row label="- Cash" value={minorAmount(shift.cashMinor)} />
          <Row label="- Pay In" value={minorAmount(shift.payInMinor ?? 0)} />
          <Row label="- Pay Out" value={minorAmount(shift.payOutMinor ?? 0)} />
          <Row label="- Safe Drop" value={minorAmount(shift.safeDropMinor ?? 0)} />
          <Row label="- Card" value={minorAmount(shift.cardMinor)} />
          {shift.countedCardMinor != null && (
            <>
              <Row label="- Card Terminal Count" value={minorAmount(shift.countedCardMinor)} />
              <Row
                label="- Card Over/Short"
                value={shift.cardOverShortMinor != null ? minorAmount(shift.cardOverShortMinor) : '0.00'}
              />
            </>
          )}
          <Row label="- Orders" value={String(shift.orderCount)} />
          <Row label={`- Refunds (${shift.refundCount})`} value={minorAmount(shift.refundMinor)} />
          <Row label="- Shift Sales" value={minorAmount(shift.totalSalesMinor)} bold />
          {exceedsVarianceAlert(shift.overShortMinor, shift.cardOverShortMinor, summary.varianceAlertMinor) && (
            <p className="thermal-note">Over threshold</p>
          )}
          {index < summary.shifts.length - 1 && <hr className="thermal-rule" />}
        </div>
      ))}
    </ThermalPaper>
  );
}
