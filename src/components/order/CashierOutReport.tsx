import { BRANCHES, configuredBranches } from "@/branches/branches";
import { minorAmount } from "@/lib/money";
import { exceedsVarianceAlert } from "@/ordering/shift-math";
import type { ShiftRecord } from "@/ordering/shifts";
import { nationalPhone } from "@/ordering/checkout/validation";
import { ThermalPaper } from "./ThermalPaper";

function receiptAmount(minor: number): string {
  const raw = minorAmount(minor);
  const negative = raw.startsWith("-");
  const [whole, fraction] = (negative ? raw.slice(1) : raw).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}.${fraction}`;
}

function cashierOutTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Qatar",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h12",
  }).formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("month")}/${pick("day")}/${pick("year")} ${pick("hour")}:${pick("minute")}:${pick("second")} ${pick("dayPeriod")}`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="thermal-row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function PayRow({
  label,
  cashierOut,
  overShort,
}: {
  label: string;
  cashierOut: string;
  overShort: string;
}) {
  return (
    <div className="cashier-out-pay">
      <span>{label}</span>
      <span>{cashierOut}</span>
      <span>{overShort}</span>
    </div>
  );
}

/**
 * 80mm thermal Cashier-Out Report. Layout follows the restaurant's printed
 * close-shift slip. Rows are the cash movements and tenders the app records.
 */
export function CashierOutReport({
  shift,
  logo = "/brand/logo.svg",
  branches,
  embedded = false,
  banner = "Cashier-Out Report",
}: {
  shift: ShiftRecord;
  logo?: string;
  branches?: Parameters<typeof configuredBranches>[0];
  embedded?: boolean;
  banner?: string;
}) {
  const summary = shift.summary;
  if (!summary) return null;
  const branch = (branches ? configuredBranches(branches) : BRANCHES).find(
    (b) => b.slug === shift.branchId,
  );
  const branchName = branch?.name ?? shift.branchId;
  const branchPhone = branch ? nationalPhone(branch.phone) : "";
  const zero = receiptAmount(0);
  const cardOut =
    summary.countedCardMinor != null
      ? receiptAmount(summary.countedCardMinor)
      : "-";
  const cardOverShort =
    summary.cardOverShortMinor != null
      ? receiptAmount(summary.cardOverShortMinor)
      : "-";
  const cashOut =
    summary.countedCashMinor != null
      ? receiptAmount(summary.countedCashMinor)
      : "-";
  const cashOverShort =
    summary.overShortMinor != null
      ? receiptAmount(summary.overShortMinor)
      : "-";
  const crossShiftCashRefund = summary.crossShiftCashRefundMinor ?? 0;
  const cashBackRefund = summary.cashBackRefundMinor ?? 0;

  return (
    <ThermalPaper embedded={embedded}>
      <div className="cashier-out-slip">
        <header className="thermal-brand">
          {/* Native img is intentional: the print frame waits for its decode before printing. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="thermal-logo"
            src={logo}
            alt="Sushinaa"
            width="144"
            height="138"
          />
          <h1>Sushinaa Restaurant</h1>
          <p className="thermal-branch">{branchName}</p>
          {branchPhone ? <p className="thermal-branch">{branchPhone}</p> : null}
        </header>
        <p className="ticket-banner">{banner}</p>
        <hr className="thermal-rule" />
        <Row label="Cashier:" value={shift.closedBy ?? shift.openedBy} />
        <Row label="Sign In Time:" value={cashierOutTime(shift.openedAt)} />
        <Row
          label="Sign Out Time:"
          value={shift.closedAt ? cashierOutTime(shift.closedAt) : "-"}
        />
        <hr className="thermal-rule" />

        <p className="cashier-out-section">A. Cash In/Out</p>
        <Row
          label="- Beginning Balance"
          value={receiptAmount(summary.openingFloatMinor)}
        />
        <Row
          label="- Total Cash Sales"
          value={receiptAmount(summary.cashMinor)}
        />
        <Row
          label="- Cash Payment In"
          value={receiptAmount(summary.payInMinor ?? 0)}
        />
        <Row
          label="- Cash Payment Out"
          value={receiptAmount(summary.payOutMinor ?? 0)}
        />
        <Row
          label="- Safe Drop"
          value={receiptAmount(summary.safeDropMinor ?? 0)}
        />
        {crossShiftCashRefund > 0 && (
          <Row
            label="- Prior Shift Cash Refunds"
            value={receiptAmount(crossShiftCashRefund)}
          />
        )}
        {cashBackRefund > 0 && (
          <Row
            label="- Cash Back Adjustments"
            value={receiptAmount(cashBackRefund)}
          />
        )}
        <Row
          label="- Total Cash In Register"
          value={receiptAmount(summary.expectedCashMinor)}
        />
        <Row label="- Cashier-Out (Cash)" value={cashOut} />
        <Row label="- Cash Over/Short" value={cashOverShort} />
        <Row label="- Cashier-Out (Card)" value={cardOut} />
        <Row label="- Card Over/Short" value={cardOverShort} />
        <hr className="thermal-rule" />

        <div className="cashier-out-pay cashier-out-pay-head">
          <span>Pay Type</span>
          <span>Cashier-Out</span>
          <span>Over Short</span>
        </div>
        <hr className="thermal-rule" />
        <PayRow label="Cash" cashierOut={cashOut} overShort={cashOverShort} />
        <PayRow label="Card" cashierOut={cardOut} overShort={cardOverShort} />
        <PayRow
          label="Sadad"
          cashierOut={receiptAmount(
            (summary.sadadPosMinor ?? 0) + summary.sadadMinor,
          )}
          overShort={zero}
        />
        <PayRow
          label="Pay at pickup"
          cashierOut={receiptAmount(summary.payAtPickupMinor)}
          overShort={zero}
        />
        {exceedsVarianceAlert(
          summary.overShortMinor,
          summary.cardOverShortMinor,
          summary.varianceAlertMinor,
        ) && <p className="thermal-note">Over threshold</p>}
        {shift.closeNote && (
          <p className="thermal-note">Note: {shift.closeNote}</p>
        )}
      </div>
    </ThermalPaper>
  );
}
