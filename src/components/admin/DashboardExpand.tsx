'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '@/i18n/locale';
import { configuredBranches } from '@/branches/branches';
import { formatMinor } from '@/lib/money';
import { formatOrderNumber } from '@/ordering/order-number';
import type { MenuData } from '@/cms/schema';
import type {
  BranchComparisonData, ExpandView, LedgerExpandData, MenuPerformanceData,
  OperationsExpandData, PaymentsExpandData, ServiceExpandData,
} from '@/ordering/operations-contracts';
import { filterMenuPerformance, sortMenuPerformance } from '@/ordering/operations-expand-helpers';
import { OpsIcon } from './OperationsUI';

function reportLabel(value: string, ar: boolean) {
  if (!ar) return value;
  const labels: Record<string, string> = {
    'Net sales': 'صافي المبيعات', 'Number of sales': 'عدد المبيعات', 'Average sale': 'متوسط البيع', 'Items sold': 'الأصناف المباعة',
    'Total discounts and comps': 'إجمالي الخصومات والمجاملات', Refunds: 'المبالغ المستردة', 'Gross sales': 'المبيعات الإجمالية',
    'Less item discounts': 'خصومات الأصناف', 'Less complimentary items': 'الأصناف المجانية', 'Less order discounts': 'خصومات الطلب',
    'Less coupons': 'القسائم', 'Legacy order adjustments': 'تسويات الطلبات القديمة', Cash: 'نقد', Card: 'بطاقة', Sadad: 'سداد',
    'Pay at pickup': 'الدفع عند الاستلام', Total: 'الإجمالي', 'Total payments recorded': 'إجمالي المدفوعات المسجلة',
    'Adjustments after payment': 'تسويات بعد الدفع', 'Staff orders': 'طلبات الموظفين', 'Website car pickup': 'استلام السيارة من الموقع',
    'Website payments': 'مدفوعات الموقع', 'Earlier orders without a staff name': 'طلبات سابقة بلا اسم موظف',
    'Earlier orders without a cashier': 'طلبات سابقة بلا أمين صندوق', 'Other items': 'أصناف أخرى', Other: 'أخرى',
    'Customer request': 'طلب العميل', 'Wrong item': 'صنف خاطئ', 'Item unavailable': 'الصنف غير متوفر', 'Quality issue': 'مشكلة في الجودة',
    'Staff error': 'خطأ الموظف', Goodwill: 'مجاملة', Loyalty: 'ولاء', 'Duplicate order': 'طلب مكرر', 'Test order': 'طلب تجريبي',
    'Created in error': 'أُنشئ بالخطأ', Unavailable: 'غير متوفر', 'Branch closed': 'الفرع مغلق', Percentage: 'نسبة مئوية',
    'Fixed amount': 'مبلغ ثابت', 'Shift totals match this report': 'إجمالي الورديات يطابق هذا التقرير',
    'Money returned to customers': 'مبالغ أُعيدت للعملاء', 'Money still owed to customers': 'مبالغ ما زالت مستحقة للعملاء',
    Spicy: 'حار', 'Not spicy': 'عادي', Sunday: 'الأحد', Monday: 'الاثنين', Tuesday: 'الثلاثاء', Wednesday: 'الأربعاء',
    Thursday: 'الخميس', Friday: 'الجمعة', Saturday: 'السبت',
  };
  return labels[value] ?? value;
}

function expandQuery(view: ExpandView, branch: string, period: string, from: string, to: string) {
  const query = new URLSearchParams({ period, view });
  if (branch) query.set('branch', branch);
  if (period === 'custom') {
    if (from) query.set('from', from);
    if (to) query.set('to', to);
  }
  return query.toString();
}

export function DashboardExpand({
  view, menu, branch, period, from, to, onClose,
}: {
  view: ExpandView; menu: MenuData; branch: string; period: string; from: string; to: string; onClose: () => void;
}) {
  const { lang } = useLocale();
  const ar = lang === 'ar';
  const text = (en: string, arabic: string) => ar ? arabic : en;
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<{ key: string; data: OperationsExpandData } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<'quantity' | 'revenue'>('quantity');
  const [category, setCategory] = useState('');
  const [zeroSale, setZeroSale] = useState(false);
  const [chart, setChart] = useState<'orders' | 'sales'>('orders');
  const num = (v: number) => new Intl.NumberFormat(lang).format(v);
  const money = (v: number) => formatMinor(v, lang);
  const mins = (v: number | null | undefined) => v == null ? '—' : `${num(v)} ${text('min', 'د')}`;
  const pct = (v: number) => `${num(v)}%`;
  const branches = configuredBranches(menu.branches);
  const branchName = (id: string) => {
    const found = branches.find((item) => item.slug === id);
    return found ? (ar ? found.nameAr : found.name) : id;
  };
  const titles: Record<ExpandView, [string, string]> = {
    menu: ['Full menu performance', 'أداء القائمة الكامل'],
    branches: ['Branch comparison', 'مقارنة الفروع'],
    service: ['Speed and bottlenecks', 'السرعة والاختناقات'],
    ledger: ['Period ledger', 'سجل الفترة'],
    payments: ['Daily sales by payment type', 'المبيعات اليومية حسب طريقة الدفع'],
  };

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const requestKey = expandQuery(view, branch, period, from, to);
  useEffect(() => {
    let live = true;
    fetch(`/api/admin/operations/expand?${requestKey}`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw Error('Unavailable');
        return response.json() as Promise<OperationsExpandData>;
      })
      .then((payload) => { if (live) { setResult({ key: requestKey, data: payload }); setFailedKey(null); } })
      .catch(() => { if (live) setFailedKey(requestKey); });
    return () => { live = false; };
  }, [requestKey]);
  const data = result?.key === requestKey ? result.data : null;
  const failed = failedKey === requestKey;

  const menuRows = useMemo(() => {
    if (data?.view !== 'menu') return [];
    return sortMenuPerformance(filterMenuPerformance(data.rows, { category: category || undefined, zeroSale }), sort);
  }, [data, category, zeroSale, sort]);

  async function exportCsv() {
    const query = `${expandQuery('ledger', branch, period, from, to)}&format=csv`;
    const response = await fetch(`/api/admin/operations/expand?${query}`, { cache: 'no-store' });
    if (!response.ok) return;
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const match = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '');
    link.href = href;
    link.download = match?.[1] ?? 'sushinaa-ledger.csv';
    link.click();
    URL.revokeObjectURL(href);
  }

  return (
    <dialog
      ref={dialog}
      className="ops-expand-dialog"
      aria-labelledby="ops-expand-title"
      onClose={onClose}
      onCancel={onClose}
    >
      <header className="admin-dialog-head">
        <div>
          <h2 id="ops-expand-title">{text(...titles[view])}</h2>
          <small>{data ? `${data.range.from} ${text('to', 'إلى')} ${data.range.to}` : text('Loading…', 'جارٍ التحميل…')}</small>
        </div>
        <button type="button" className="ops-icon-btn" aria-label={text('Close', 'إغلاق')} onClick={() => dialog.current?.close()}>
          <OpsIcon name="close" size={16} />
        </button>
      </header>
      <div className="admin-dialog-body ops-expand-body">
        {failed && <p className="ops-inline-message ops-message-error" role="alert">{text('Could not load this view.', 'تعذّر تحميل هذا العرض.')}</p>}
        {!data && !failed && <p className="ops-orders-loading">{text('Loading…', 'جارٍ التحميل…')}</p>}
        {data?.view === 'menu' && (
          <MenuExpand
            data={data}
            rows={menuRows}
            sort={sort}
            category={category}
            zeroSale={zeroSale}
            onSort={setSort}
            onCategory={setCategory}
            onZeroSale={setZeroSale}
            text={text}
            num={num}
            money={money}
            pct={pct}
            ar={ar}
          />
        )}
        {data?.view === 'branches' && <BranchExpand data={data} text={text} num={num} money={money} mins={mins} branchName={branchName} />}
        {data?.view === 'service' && <ServiceExpand data={data} text={text} num={num} money={money} mins={mins} branchName={branchName} />}
        {data?.view === 'ledger' && (
          <LedgerExpand data={data} chart={chart} onChart={setChart} onExport={exportCsv} text={text} num={num} money={money} lang={lang} />
        )}
        {data?.view === 'payments' && <PaymentsExpand data={data} text={text} num={num} money={money} ar={ar} branch={branch} />}
      </div>
    </dialog>
  );
}

function PaymentsExpand({
  data, text, num, money, ar, branch,
}: {
  data: PaymentsExpandData;
  text: (en: string, arabic: string) => string;
  num: (v: number) => string;
  money: (v: number) => string;
  ar: boolean;
  branch: string;
}) {
  async function download(kind: 'pdf' | 'csv') {
    const query = new URLSearchParams({ period: 'custom', from: data.range.from, to: data.range.to });
    if (branch) query.set('branch', branch);
    const response = await fetch(`/api/admin/sales-report/${kind}?${query}`, { cache: 'no-store' });
    if (!response.ok) return;
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `sushinaa-sales.${kind}`;
    link.click();
    URL.revokeObjectURL(href);
  }
  return (
    <>
      <p className="ops-inline-message">{data.convention}</p>
      <div className="ops-expand-toolbar">
        <button type="button" className="ops-quiet-button" onClick={() => void download('csv')}>{text('Download CSV', 'تنزيل CSV')}</button>
        <button type="button" className="ops-quiet-button" onClick={() => void download('pdf')}>{text('Download PDF', 'تنزيل PDF')}</button>
      </div>
      <div className="ops-expand-table ops-daily-sales-table">
        <table>
          <thead>
            <tr>
              <th>{text('Business day', 'يوم العمل')}</th>
              {data.totals.payments.map((line) => <th key={line.key} className="ops-num">{ar ? line.labelAr : line.label}</th>)}
              <th className="ops-num">{text('Number of sales', 'عدد المبيعات')}</th>
              <th className="ops-num">{text('Total', 'الإجمالي')}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.date}>
                <td>{row.date}</td>
                {row.payments.map((line) => <td key={line.key} className="ops-num"><span>{money(line.amountMinor)}</span><small>{num(line.count)}</small></td>)}
                <td className="ops-num">{num(row.salesCount)}</td>
                <td className="ops-num">{money(row.netSalesMinor)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>{text('Total', 'الإجمالي')}</th>
              {data.totals.payments.map((line) => <th key={line.key} className="ops-num"><span>{money(line.amountMinor)}</span><small>{num(line.count)}</small></th>)}
              <th className="ops-num">{num(data.totals.salesCount)}</th>
              <th className="ops-num">{money(data.totals.netSalesMinor)}</th>
            </tr>
          </tfoot>
        </table>
      </div>
      {(data.tables ?? []).filter((table) => table.id !== 'daily').map((table) => (
        <section key={table.id} className="ops-report-section">
          <h3>{ar ? table.titleAr : table.title}</h3>
          {table.note && <p className="ops-inline-message">{ar ? table.noteAr || table.note : table.note}</p>}
          <div className="ops-expand-table">
            <table>
              <thead><tr>{table.columns.map((column, index) => <th key={column.label} className={column.kind === 'text' && !table.rows.some((row) => typeof row.values[index] === 'number') ? undefined : 'ops-num'}>{ar ? column.labelAr : column.label}</th>)}</tr></thead>
              <tbody>
                {table.rows.map((row, index) => (
                  <tr key={`${table.id}-${index}`}>
                    {row.values.map((value, cell) => {
                      const kind = row.kinds?.[cell] ?? table.columns[cell]?.kind;
                      const textValue = typeof value !== 'number' ? reportLabel(value, ar) : kind === 'money' ? money(value) : kind === 'share' ? `${(value / 100).toFixed(1)}%` : num(value);
                      const Tag = row.total ? 'th' : 'td';
                      return <Tag key={cell} className={typeof value === 'number' ? 'ops-num' : undefined}>{textValue}</Tag>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

function MenuExpand({
  data, rows, sort, category, zeroSale, onSort, onCategory, onZeroSale, text, num, money, pct, ar,
}: {
  data: MenuPerformanceData;
  rows: MenuPerformanceData['rows'];
  sort: 'quantity' | 'revenue';
  category: string;
  zeroSale: boolean;
  onSort: (value: 'quantity' | 'revenue') => void;
  onCategory: (value: string) => void;
  onZeroSale: (value: boolean) => void;
  text: (en: string, arabic: string) => string;
  num: (v: number) => string;
  money: (v: number) => string;
  pct: (v: number) => string;
  ar: boolean;
}) {
  return (
    <>
      <div className="ops-expand-toolbar">
        <div className="ops-segment" aria-label={text('Sort by', 'الترتيب حسب')}>
          <button type="button" aria-pressed={sort === 'quantity'} onClick={() => onSort('quantity')}>{text('Quantity', 'الكمية')}</button>
          <button type="button" aria-pressed={sort === 'revenue'} onClick={() => onSort('revenue')}>{text('Revenue', 'الإيراد')}</button>
        </div>
        <label className="ops-expand-filter">
          <span className="sr-only">{text('Category', 'التصنيف')}</span>
          <select value={category} onChange={(event) => onCategory(event.target.value)} aria-label={text('Category', 'التصنيف')}>
            <option value="">{text('All categories', 'كل التصنيفات')}</option>
            {data.categories.map((item) => <option key={item.id} value={item.id}>{ar ? item.nameAr || item.name : item.name}</option>)}
          </select>
        </label>
        <button type="button" className="ops-quiet-button" aria-pressed={zeroSale} onClick={() => onZeroSale(!zeroSale)}>
          {text('Zero-sale items', 'أصناف بلا مبيعات')}
        </button>
      </div>
      <div className="ops-expand-table ops-expand-menu-table">
        <table>
          <thead>
            <tr>
              <th>{text('Dish', 'الصنف')}</th>
              <th>{text('Category', 'التصنيف')}</th>
              <th className="ops-num">{text('Quantity', 'الكمية')}</th>
              <th className="ops-num">{text('Revenue', 'الإيراد')}</th>
              <th className="ops-num">{text('Share of sales', 'حصة المبيعات')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.dishId} className={row.quantity === 0 ? 'is-zero' : undefined}>
                <td>{ar ? row.nameAr || row.name : row.name}</td>
                <td>{ar ? row.categoryNameAr || row.categoryName : row.categoryName}</td>
                <td className="ops-num">{num(row.quantity)}</td>
                <td className="ops-num">{money(row.revenueMinor)}</td>
                <td className="ops-num">{pct(row.sharePct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="ops-chart-empty">{text('No dishes match these filters.', 'لا توجد أصناف تطابق عوامل التصفية.')}</p>}
      </div>
    </>
  );
}

function BranchExpand({
  data, text, num, money, mins, branchName,
}: {
  data: BranchComparisonData;
  text: (en: string, arabic: string) => string;
  num: (v: number) => string;
  money: (v: number) => string;
  mins: (v: number | null | undefined) => string;
  branchName: (id: string) => string;
}) {
  return (
    <div className="ops-expand-table">
      <table>
        <thead>
          <tr>
            <th>{text('Branch', 'الفرع')}</th>
            <th className="ops-num">{text('Paid sales', 'المبيعات المدفوعة')}</th>
            <th className="ops-num">{text('Orders', 'الطلبات')}</th>
            <th className="ops-num">{text('Average order', 'متوسط الطلب')}</th>
            <th className="ops-num">{text('Online', 'عبر الإنترنت')}</th>
            <th className="ops-num">{text('Staff Punch', 'طلب الموظف')}</th>
            <th className="ops-num">{text('Cash', 'نقد')}</th>
            <th className="ops-num">{text('Card and Sadad', 'بطاقة وسداد')}</th>
            <th className="ops-num">{text('Cancelled or voided', 'ملغاة')}</th>
            <th className="ops-num">{text('Avg prep', 'متوسط التحضير')}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.id}>
              <td>{branchName(row.id)}</td>
              <td className="ops-num">{money(row.paidSalesMinor)}</td>
              <td className="ops-num">{num(row.orders)}</td>
              <td className="ops-num">{money(row.averageMinor)}</td>
              <td className="ops-num">{num(row.onlineOrders)}</td>
              <td className="ops-num">{num(row.staffOrders)}</td>
              <td className="ops-num">{money(row.cashMinor)}</td>
              <td className="ops-num">{money(row.cardSadadMinor)}</td>
              <td className="ops-num">{num(row.cancelledVoided)}</td>
              <td className="ops-num">{mins(row.avgPrepMinutes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ServiceExpand({
  data, text, num, money, mins, branchName,
}: {
  data: ServiceExpandData;
  text: (en: string, arabic: string) => string;
  num: (v: number) => string;
  money: (v: number) => string;
  mins: (v: number | null | undefined) => string;
  branchName: (id: string) => string;
}) {
  const peak = Math.max(1, ...data.hours.map((row) => row.orders));
  return (
    <div className="ops-expand-stack">
      <div className="ops-expand-service-top">
      <section>
        <h3>{text('Branch averages', 'متوسطات الفروع')}</h3>
        <div className="ops-expand-table">
          <table>
            <thead>
              <tr>
                <th>{text('Branch', 'الفرع')}</th>
                <th className="ops-num">{text('Accept', 'القبول')}</th>
                <th className="ops-num">{text('Prep', 'التحضير')}</th>
                <th className="ops-num">{text('Collection', 'الاستلام')}</th>
                <th className="ops-num">{text('Busiest hour', 'أكثر ساعة ازدحاماً')}</th>
                <th className="ops-num">{text('Orders', 'الطلبات')}</th>
              </tr>
            </thead>
            <tbody>
              {data.branches.map((row) => (
                <tr key={row.id}>
                  <td>{branchName(row.id)}</td>
                  <td className="ops-num">{mins(row.acceptMinutes)}</td>
                  <td className="ops-num">{mins(row.prepMinutes)}</td>
                  <td className="ops-num">{mins(row.collectionMinutes)}</td>
                  <td className="ops-num">{row.busiestHour ? `${row.busiestHour}:00` : '—'}</td>
                  <td className="ops-num">{num(row.busiestHourOrders)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h3>{text('Busiest hours, Qatar time', 'أكثر الساعات ازدحاماً بتوقيت قطر')}</h3>
        <div className="ops-expand-table ops-expand-hours">
          <table>
            <thead>
              <tr>
                <th>{text('Hour', 'الساعة')}</th>
                <th className="ops-num">{text('Orders', 'الطلبات')}</th>
                <th className="ops-num">{text('Paid sales', 'المبيعات المدفوعة')}</th>
                <th>{text('Share', 'الحصة')}</th>
              </tr>
            </thead>
            <tbody>
              {data.hours.filter((row) => row.orders > 0).map((row) => (
                <tr key={row.hour}>
                  <td className="ops-expand-id">{row.hour}:00</td>
                  <td className="ops-num">{num(row.orders)}</td>
                  <td className="ops-num">{money(row.salesMinor)}</td>
                  <td><span className="ops-branch-bar" aria-hidden="true"><span style={{ width: `${Math.max(4, row.orders / peak * 100)}%` }} /></span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </div>
      <section>
        <h3>{text('Slowest orders', 'أبطأ الطلبات')}</h3>
        <div className="ops-expand-table ops-expand-slow-table">
          <table>
            <thead>
              <tr>
                <th>{text('Order', 'الطلب')}</th>
                <th>{text('Branch', 'الفرع')}</th>
                <th>{text('Channel', 'القناة')}</th>
                <th className="ops-num">{text('Accept', 'القبول')}</th>
                <th className="ops-num">{text('Prep', 'التحضير')}</th>
                <th className="ops-num">{text('Collection', 'الاستلام')}</th>
                <th className="ops-num">{text('Total', 'الإجمالي')}</th>
              </tr>
            </thead>
            <tbody>
              {data.slowest.map((row) => (
                <tr key={row.orderId}>
                  <td className="ops-expand-id" dir="ltr">#{formatOrderNumber(row.orderNumber)}</td>
                  <td>{branchName(row.branchId)}</td>
                  <td><span className={`ops-expand-badge${row.channel === 'staff' ? ' is-staff' : ''}`}>{row.channel === 'staff' ? text('Staff Punch', 'طلب الموظف') : text('Online', 'عبر الإنترنت')}</span></td>
                  <td className="ops-num">{mins(row.acceptMinutes)}</td>
                  <td className="ops-num">{mins(row.prepMinutes)}</td>
                  <td className="ops-num">{mins(row.collectionMinutes)}</td>
                  <td className="ops-num">{mins(row.totalMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.slowest.length === 0 && <p className="ops-chart-empty">{text('No timed orders in this period.', 'لا توجد طلبات موقوتة في هذه الفترة.')}</p>}
        </div>
      </section>
    </div>
  );
}

function LedgerExpand({
  data, chart, onChart, onExport, text, num, money, lang,
}: {
  data: LedgerExpandData;
  chart: 'orders' | 'sales';
  onChart: (value: 'orders' | 'sales') => void;
  onExport: () => void;
  text: (en: string, arabic: string) => string;
  num: (v: number) => string;
  money: (v: number) => string;
  lang: string;
}) {
  const max = Math.max(1, ...data.rows.map((row) => chart === 'orders' ? row.orders : row.netSalesMinor));
  const label = (key: string) => data.hourly
    ? `${key}:00`
    : new Date(`${key}T12:00:00+03:00`).toLocaleDateString(lang, { day: 'numeric', month: 'short', timeZone: 'Asia/Qatar' });
  return (
    <div className="ops-expand-stack">
      <div className="ops-expand-toolbar">
        <div className="ops-segment" aria-label={text('Chart measure', 'مقياس الرسم')}>
          <button type="button" aria-pressed={chart === 'orders'} onClick={() => onChart('orders')}>{text('Orders', 'الطلبات')}</button>
          <button type="button" aria-pressed={chart === 'sales'} onClick={() => onChart('sales')}>{text('Sales', 'المبيعات')}</button>
        </div>
        <button type="button" className="ops-export" onClick={onExport}>{text('Export CSV', 'تصدير CSV')}</button>
      </div>
      <div className="ops-chart ops-expand-chart" role="group" aria-label={text('Orders over time', 'الطلبات مع مرور الوقت')}>
        {data.rows.map((row, i) => {
          const value = chart === 'orders' ? row.orders : row.netSalesMinor;
          const point = label(row.key);
          const description = `${point} ${chart === 'orders' ? `${num(row.orders)} ${text('orders', 'طلبات')}` : money(row.netSalesMinor)}`;
          return (
            <div className="ops-chart-column" key={row.key}>
              <button type="button" style={{ height: `${value ? Math.max(5, value / max * 100) : 2}%` }} className={value ? '' : 'is-zero'} aria-label={description} data-tooltip={description} />
              <span>{i === 0 || i === data.rows.length - 1 || i % Math.ceil(data.rows.length / 6) === 0 ? point : ''}</span>
            </div>
          );
        })}
      </div>
      <div className="ops-expand-table">
        <table>
          <thead>
            <tr>
              <th>{text('Period', 'الفترة')}</th>
              <th className="ops-num">{text('Orders', 'الطلبات')}</th>
              <th className="ops-num">{text('Gross sales', 'المبيعات الإجمالية')}</th>
              <th className="ops-num">{text('Coupon discounts', 'خصومات القسائم')}</th>
              <th className="ops-num">{text('Voids and refunds', 'الإلغاء والاسترداد')}</th>
              <th className="ops-num">{text('Net sales', 'صافي المبيعات')}</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.key}>
                <td className="ops-expand-id">{label(row.key)}</td>
                <td className="ops-num">{num(row.orders)}</td>
                <td className="ops-num">{money(row.grossSalesMinor)}</td>
                <td className="ops-num">{money(row.couponDiscountsMinor)}</td>
                <td className="ops-num">{money(row.voidsRefundsMinor)}</td>
                <td className="ops-num">{money(row.netSalesMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
