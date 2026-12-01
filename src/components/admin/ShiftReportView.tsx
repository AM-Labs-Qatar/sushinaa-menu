'use client';
import { BRANCHES } from '@/branches/branches';
import { formatQatarDateTime } from '@/lib/datetime';
import { formatMinor } from '@/lib/money';
import { formatOrderNumber } from '@/ordering/order-number';
import type { ShiftRecord } from '@/ordering/shifts';

export function ShiftReportView({
  shift,
  lang = 'en',
  onPrint,
}: {
  shift: ShiftRecord;
  lang?: 'en' | 'ar';
  onPrint?: () => void;
}) {
  const ar = lang === 'ar';
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const branch = BRANCHES.find((b) => b.slug === shift.branchId);
  const branchName = branch ? (ar ? branch.nameAr : branch.name) : shift.branchId;
  const summary = shift.summary;
  if (!summary) return null;

  const overShort = summary.overShortMinor ?? 0;
  const overShortLabel = overShort === 0
    ? text('Balanced', 'متطابق')
    : overShort > 0
      ? text(`Over by ${formatMinor(overShort, lang)}`, `زيادة ${formatMinor(overShort, lang)}`)
      : text(`Short by ${formatMinor(Math.abs(overShort), lang)}`, `نقص ${formatMinor(Math.abs(overShort), lang)}`);

  return (
    <article className="ops-panel ops-shift-report" dir={ar ? 'rtl' : 'ltr'}>
      <header className="ops-shift-report-head">
        <div>
          <div className="ops-shift-head-row">
            <h2>{text('Close-of-day report', 'تقرير إغلاق اليوم')}</h2>
            <span className="ops-pay-badge is-cash">{branchName}</span>
          </div>
          <div className="ops-shift-meta-row">
            <span>{text('Opened:', 'الفتح:')} {formatQatarDateTime(shift.openedAt)} ({shift.openedBy})</span>
            {shift.closedAt && (
              <span>{text('Closed:', 'الإغلاق:')} {formatQatarDateTime(shift.closedAt)} ({shift.closedBy})</span>
            )}
          </div>
        </div>
        {onPrint && (
          <button type="button" className="ops-quiet-button" onClick={onPrint}>
            {text('Print report', 'طباعة التقرير')}
          </button>
        )}
      </header>

      <dl className="ops-shift-grid">
        <div>
          <dt>{text('Total orders', 'إجمالي الطلبات')}</dt>
          <dd dir="ltr">{summary.orderCount}</dd>
        </div>
        <div>
          <dt>{text('POS orders', 'طلبات نقطة البيع')}</dt>
          <dd dir="ltr">{summary.posOrderCount}</dd>
        </div>
        <div>
          <dt>{text('Cash payments', 'مدفوعات النقد')}</dt>
          <dd dir="ltr">{formatMinor(summary.cashMinor, lang)}</dd>
        </div>
        <div>
          <dt>{text('Card payments', 'مدفوعات البطاقة')}</dt>
          <dd dir="ltr">{formatMinor(summary.cardMinor, lang)}</dd>
        </div>
        {summary.payAtPickupCount > 0 && (
          <div>
            <dt>{text('Pay at pickup', 'الدفع عند الاستلام')} ({summary.payAtPickupCount})</dt>
            <dd dir="ltr">{formatMinor(summary.payAtPickupMinor, lang)}</dd>
          </div>
        )}
        <div>
          <dt>{text('Total sales', 'إجمالي المبيعات')}</dt>
          <dd dir="ltr"><strong>{formatMinor(summary.totalSalesMinor, lang)}</strong></dd>
        </div>
      </dl>

      <section className="ops-shift-section">
        <h3>{text('Cash drawer reconciliation', 'مطابقة درج النقد')}</h3>
        <dl className="ops-shift-grid">
          <div>
            <dt>{text('Opening float', 'الرصيد الافتتاحي')}</dt>
            <dd dir="ltr">{formatMinor(summary.openingFloatMinor, lang)}</dd>
          </div>
          <div>
            <dt>{text('Expected cash', 'النقد المتوقع')}</dt>
            <dd dir="ltr">{formatMinor(summary.expectedCashMinor, lang)}</dd>
          </div>
          <div>
            <dt>{text('Counted cash', 'النقد المعدود')}</dt>
            <dd dir="ltr">{summary.countedCashMinor != null ? formatMinor(summary.countedCashMinor, lang) : '-'}</dd>
          </div>
          <div>
            <dt>{text('Over / Short', 'الفرق')}</dt>
            <dd dir="ltr"><strong>{overShortLabel}</strong></dd>
          </div>
        </dl>
        {shift.closeNote && <p className="ops-shift-note">{text('Note', 'ملاحظة')}: {shift.closeNote}</p>}
      </section>

      <section className="ops-shift-section">
        <h3>{text('Website orders (Sadad)', 'طلبات الموقع (سداد)')}</h3>
        <div className="ops-shift-meta-row">
          <span>{text('Orders:', 'الطلبات:')} <strong>{summary.sadadOrderCount}</strong></span>
          <span>{text('Total:', 'الإجمالي:')} <strong dir="ltr">{formatMinor(summary.sadadMinor, lang)}</strong></span>
        </div>
        {summary.sadadOrders.length > 0 ? (
          <div className="ops-shift-table-wrap">
            <table className="ops-shift-table">
              <thead>
                <tr>
                  <th>{text('Order', 'الطلب')}</th>
                  <th>{text('Paid at', 'وقت الدفع')}</th>
                  <th>{text('Sadad ref', 'مرجع سداد')}</th>
                  <th>{text('Total', 'الإجمالي')}</th>
                </tr>
              </thead>
              <tbody>
                {summary.sadadOrders.map((item) => (
                  <tr key={item.orderId}>
                    <td dir="ltr">#{formatOrderNumber(item.orderNumber)}</td>
                    <td>{formatQatarDateTime(item.paidAt)}</td>
                    <td dir="ltr">{item.reference ?? '-'}</td>
                    <td dir="ltr">{formatMinor(item.totalMinor, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="ops-inline-message">{text('No Sadad website orders in this shift.', 'لا توجد طلبات موقع (سداد) في هذه الوردية.')}</p>
        )}
      </section>
    </article>
  );
}
