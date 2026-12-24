import { BRANCHES, configuredBranches } from '@/branches/branches';
import { minorAmount } from '@/lib/money';
import { exceedsVarianceAlert } from '@/ordering/shift-math';
import type { ShiftRecord } from '@/ordering/shifts';
import { nationalPhone } from '@/ordering/checkout/validation';
import { ThermalPaper } from './ThermalPaper';

function receiptAmount(minor: number): string {
  const raw = minorAmount(minor);
  const negative = raw.startsWith('-');
  const [whole, fraction] = (negative ? raw.slice(1) : raw).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${fraction}`;
}

function cashierOutTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Qatar',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h12',
  }).formatToParts(new Date(iso));
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('month')}/${pick('day')}/${pick('year')} ${pick('hour')}:${pick('minute')}:${pick('second')} ${pick('dayPeriod')}`;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="thermal-row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function PayRow({ label, cashierOut, overShort }: { label: string; cashierOut: string; overShort: string }) {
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
 * close-shift slip. Amounts come from recorded tenders; pay types the app
 * does not record stay on the slip at 0.00.
 */
export function CashierOutReport({
  shift,
  logo = '/brand/logo.svg',
  branches,
  embedded = false,
  banner = 'Cashier-Out Report',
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
  const branchPhone = branch ? nationalPhone(branch.phone) : '';
  const zero = receiptAmount(0);
  const cardOverShort = summary.cardOverShortMinor != null ? receiptAmount(summary.cardOverShortMinor) : zero;

  return (
    <ThermalPaper embedded={embedded}>
      <div className="cashier-out-slip">
      <header className="thermal-brand">
        {/* Native img is intentional: the print frame waits for its decode before printing. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="thermal-logo" src={logo} alt="Sushinaa" width="144" height="138" />
        <h1>Sushinaa Restaurant</h1>
        <p className="thermal-branch">{branchName}</p>
        {branchPhone ? <p className="thermal-branch">{branchPhone}</p> : null}
      </header>
      <p className="ticket-banner">{banner}</p>
      <hr className="thermal-rule" />
      <Row label="Cashier:" value={shift.closedBy ?? shift.openedBy} />
      <div className="thermal-row cashier-out-id">
        <span>POS/ID:</span>
        <span>{shift.id}</span>
      </div>
      <Row label="Sign In Time:" value={cashierOutTime(shift.openedAt)} />
      <Row label="Sign Out Time:" value={shift.closedAt ? cashierOutTime(shift.closedAt) : '-'} />
      <hr className="thermal-rule" />

      <p className="cashier-out-section">A. Cash In/Out</p>
      <Row label="- Beginning Balance" value={receiptAmount(summary.openingFloatMinor)} />
      <Row label="- Total Cash Sales" value={receiptAmount(summary.cashMinor)} />
      <Row label="- Cash Payment In" value={receiptAmount(summary.payInMinor ?? 0)} />
      <Row label="- Cash Payment Out" value={receiptAmount(summary.payOutMinor ?? 0)} />
      <Row label="- Vendor Payment" value={zero} />
      <Row label="- Vendor Payment (Cash)" value={zero} />
      <Row label="- Charity Amount" value={zero} />
      <Row label="- Total Cash Collections" value={zero} />
      <Row label="- Staff Bank In Amount" value={zero} />
      <Row label="- Staff Bank Out Amount" value={zero} />
      <Row label="- Sales Commission Payments (Cash)" value={zero} />
      <Row label="- Safe Drop" value={receiptAmount(summary.safeDropMinor ?? 0)} />
      <Row label="- Total Cash In Register" value={receiptAmount(summary.expectedCashMinor)} />
      <Row
        label="- Cashier-Out (Cash)"
        value={summary.countedCashMinor != null ? receiptAmount(summary.countedCashMinor) : '-'}
      />
      <Row
        label="- Cash Over/Short"
        value={summary.overShortMinor != null ? receiptAmount(summary.overShortMinor) : '-'}
      />
      <Row label="- Delivery Cash Short" value={zero} />
      <Row label="- Cashier-Out (Card)" value={receiptAmount(summary.cardMinor)} />
      <Row label="- Card Over/Short" value={cardOverShort} />
      <hr className="thermal-rule" />

      <div className="cashier-out-pay cashier-out-pay-head">
        <span>Pay Type</span>
        <span>Cashier-Out</span>
        <span>Over Short</span>
      </div>
      <hr className="thermal-rule" />
      <PayRow label="Visa" cashierOut={zero} overShort={zero} />
      <PayRow label="Master Card" cashierOut={zero} overShort={zero} />
      <PayRow label="American Express" cashierOut={zero} overShort={zero} />
      <PayRow label="Card" cashierOut={receiptAmount(summary.cardMinor)} overShort={cardOverShort} />
      <PayRow label="Sadad App" cashierOut={receiptAmount(summary.sadadPosMinor ?? 0)} overShort={zero} />
      <PayRow label="Website (Sadad)" cashierOut={receiptAmount(summary.sadadMinor)} overShort={zero} />
      <PayRow label="Pay at pickup" cashierOut={receiptAmount(summary.payAtPickupMinor)} overShort={zero} />
      <PayRow label="Snoonu" cashierOut={zero} overShort={zero} />
      <PayRow label="Talabat Application" cashierOut={zero} overShort={zero} />
      <Row label="- Cashier-Out (Service Provider)" value={zero} />
      <Row label="- Service Provider Over/Short" value={zero} />
      {exceedsVarianceAlert(summary.overShortMinor, summary.cardOverShortMinor, summary.varianceAlertMinor) && (
        <p className="thermal-note">Over threshold</p>
      )}
      {shift.closeNote && <p className="thermal-note">Note: {shift.closeNote}</p>}
      </div>
    </ThermalPaper>
  );
}
