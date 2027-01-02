'use client';
import { useRef, useState } from 'react';
import { useLocale } from '@/i18n/locale';
import { currentBusinessMonth, previousCompletedBusinessMonth } from '@/ordering/sales-report-period';
import { useModal } from './Fields';
import { Button } from '@/components/ui/Button';
import { printThermalHtml } from './print-ticket';

export function SalesReportDownload({ branch }: { branch: string }) {
  const { lang } = useLocale();
  const ar = lang === 'ar';
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const lastMonth = previousCompletedBusinessMonth();
  const thisMonth = currentBusinessMonth();
  const [mode, setMode] = useState<'month' | 'custom'>('month');
  const [month, setMonth] = useState(lastMonth);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');

  function query() {
    const params = new URLSearchParams();
    if (branch) params.set('branch', branch);
    if (mode === 'month') {
      params.set('period', 'month');
      params.set('month', month);
    } else {
      params.set('period', 'custom');
      params.set('from', from);
      params.set('to', to);
    }
    return params.toString();
  }

  function valid() {
    if (mode === 'month') return /^\d{4}-\d{2}$/.test(month);
    return Boolean(from && to && from <= to);
  }

  async function download(kind: 'pdf' | 'csv') {
    if (!valid()) {
      setError(text('Choose a valid month or date range.', 'اختر شهراً أو فترة صحيحة.'));
      return;
    }
    setError('');
    const response = await fetch(`/api/admin/sales-report/${kind}?${query()}`, { cache: 'no-store' });
    if (!response.ok) {
      setError(text('Could not download the sales report.', 'تعذّر تنزيل تقرير المبيعات.'));
      return;
    }
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = `sushinaa-sales.${kind}`;
    link.click();
    URL.revokeObjectURL(href);
  }

  async function printReceipt() {
    if (!valid()) {
      setError(text('Choose a valid month or date range.', 'اختر شهراً أو فترة صحيحة.'));
      return;
    }
    setError('');
    const response = await fetch(`/api/admin/sales-report/print?${query()}`, { cache: 'no-store' });
    if (!response.ok) {
      setError(text('Could not print the sales report.', 'تعذّرت طباعة تقرير المبيعات.'));
      return;
    }
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const sheet = doc.querySelector('.ticket-sheet');
    if (!sheet) {
      setError(text('Could not print the sales report.', 'تعذّرت طباعة تقرير المبيعات.'));
      return;
    }
    await printThermalHtml(sheet.outerHTML, text('Sales report', 'تقرير المبيعات'));
  }

  return (
    <>
      <button type="button" className="ops-link" onClick={() => setOpen(true)}>
        {text('Download sales report', 'تنزيل تقرير المبيعات')}
      </button>
      {open && (
        <SalesReportDialog
          dialog={dialog}
          text={text}
          mode={mode}
          setMode={setMode}
          month={month}
          setMonth={setMonth}
          from={from}
          setFrom={setFrom}
          to={to}
          setTo={setTo}
          lastMonth={lastMonth}
          thisMonth={thisMonth}
          error={error}
          onClose={() => setOpen(false)}
          onPdf={() => void download('pdf')}
          onCsv={() => void download('csv')}
          onPrint={() => void printReceipt()}
        />
      )}
    </>
  );
}

function SalesReportDialog({
  dialog, text, mode, setMode, month, setMonth, from, setFrom, to, setTo,
  lastMonth, thisMonth, error, onClose, onPdf, onCsv, onPrint,
}: {
  dialog: React.RefObject<HTMLDialogElement | null>;
  text: (en: string, arabic: string) => string;
  mode: 'month' | 'custom';
  setMode: (mode: 'month' | 'custom') => void;
  month: string;
  setMonth: (value: string) => void;
  from: string;
  setFrom: (value: string) => void;
  to: string;
  setTo: (value: string) => void;
  lastMonth: string;
  thisMonth: string;
  error: string;
  onClose: () => void;
  onPdf: () => void;
  onCsv: () => void;
  onPrint: () => void;
}) {
  useModal(dialog);
  return (
    <dialog ref={dialog} aria-labelledby="sales-report-title" onClose={onClose} onCancel={onClose}>
      <header className="admin-dialog-head">
        <h2 id="sales-report-title">{text('Download sales report', 'تنزيل تقرير المبيعات')}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>{text('Close', 'إغلاق')}</button>
      </header>
      <div className="admin-dialog-body">
        <div className="ops-date-controls">
          <label>
            <input type="radio" name="sales-report-mode" checked={mode === 'month'} onChange={() => setMode('month')} />
            {text('Month', 'شهر')}
          </label>
          <label>
            <input type="radio" name="sales-report-mode" checked={mode === 'custom'} onChange={() => setMode('custom')} />
            {text('Custom dates', 'تواريخ مخصصة')}
          </label>
        </div>
        {mode === 'month' ? (
          <label>
            {text('Month', 'شهر')}
            <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
          </label>
        ) : (
          <div className="ops-date-controls">
            <input type="date" aria-label={text('From', 'من')} value={from} onChange={(event) => setFrom(event.target.value)} />
            <input type="date" aria-label={text('To', 'إلى')} value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
        )}
        <div className="ops-date-controls">
          <button type="button" onClick={() => { setMode('month'); setMonth(lastMonth); }}>{text('Last month', 'الشهر الماضي')}</button>
          <button type="button" onClick={() => { setMode('month'); setMonth(thisMonth); }}>{text('This month', 'هذا الشهر')}</button>
        </div>
        {error && <p className="ops-inline-message ops-message-error" role="alert">{error}</p>}
      </div>
      <footer className="admin-dialog-foot">
        <Button type="button" variant="secondary" onClick={onPrint}>{text('Print receipt', 'طباعة الإيصال')}</Button>
        <Button type="button" variant="secondary" onClick={onCsv}>{text('Download CSV', 'تنزيل CSV')}</Button>
        <Button type="button" onClick={onPdf}>{text('Download PDF', 'تنزيل PDF')}</Button>
      </footer>
    </dialog>
  );
}
