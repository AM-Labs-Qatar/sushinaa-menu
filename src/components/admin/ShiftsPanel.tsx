'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { BRANCHES, type BranchId } from '@/branches/branches';
import type { Role } from '@/cms/permissions';
import { useLocale } from '@/i18n/locale';
import { formatQatarDateTime } from '@/lib/datetime';
import { formatMinor } from '@/lib/money';
import { parseShiftMoneyMinor } from '@/ordering/shift-math';
import type { ShiftRecord, ShiftState } from '@/ordering/shifts';
import { useNotify } from './Notices';
import { ShiftReportView } from './ShiftReportView';

type ShiftApiResponse = ShiftState & { history?: ShiftRecord[] };

function formatMajorInput(minor: number | null): string {
  if (minor == null) return '0.00';
  return (minor / 100).toFixed(2);
}

export function ShiftsPanel({
  role,
  branchId,
}: {
  role: Role;
  branchId?: string;
}) {
  const { lang } = useLocale();
  const ar = lang === 'ar';
  const text = (en: string, arabic: string) => (ar ? arabic : en);
  const notify = useNotify();

  const initialBranch = (branchId && BRANCHES.some((b) => b.slug === branchId)
    ? branchId
    : BRANCHES[0].slug) as BranchId;

  const [selectedBranch, setSelectedBranch] = useState<BranchId>(initialBranch);
  const [data, setData] = useState<ShiftApiResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [floatInput, setFloatInput] = useState('0.00');
  const [countedInput, setCountedInput] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [justClosed, setJustClosed] = useState<ShiftRecord | null>(null);
  const [selectedHistory, setSelectedHistory] = useState<ShiftRecord | null>(null);

  const activeBranch = role === 'branch_staff' && branchId ? (branchId as BranchId) : selectedBranch;

  async function fetchBranch(branch: BranchId, signal?: AbortSignal) {
    const res = await fetch(`/api/admin/shifts?branch=${encodeURIComponent(branch)}`, {
      cache: 'no-store',
      signal,
    });
    const body = await res.json().catch(() => ({})) as ShiftApiResponse & { code?: string };
    if (!res.ok) throw new Error(body.code || 'LOAD_FAILED');
    return body;
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchBranch(activeBranch, controller.signal)
      .then((body) => {
        setData(body);
        setFloatInput(formatMajorInput(body.previousClosingCashMinor));
        setError('');
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setError('LOAD_FAILED');
      });
    return () => controller.abort();
  }, [activeBranch]);

  function onBranchChange(next: BranchId) {
    setSelectedBranch(next);
    setJustClosed(null);
    setSelectedHistory(null);
    setCountedInput('');
    setCloseNote('');
    setError('');
  }

  async function handleOpenShift(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const minor = parseShiftMoneyMinor(floatInput);
    if (minor == null) {
      setError('INVALID_FLOAT');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/admin/shifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: activeBranch, openingFloatMinor: minor }),
      });
      const body = await res.json().catch(() => ({})) as { code?: string };
      if (!res.ok) throw new Error(body.code || 'OPEN_FAILED');
      notify({ tone: 'ok', text: text('Shift opened', 'تم فتح الوردية') });
      setJustClosed(null);
      setCountedInput('');
      setCloseNote('');
      const refreshed = await fetchBranch(activeBranch);
      setData(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OPEN_FAILED');
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(event: FormEvent) {
    event.preventDefault();
    if (busy || !data?.openShift) return;
    const minor = parseShiftMoneyMinor(countedInput);
    if (minor == null) {
      setError('INVALID_COUNTED');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/admin/shifts/${data.openShift.id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          countedCashMinor: minor,
          ...(closeNote.trim() ? { note: closeNote.trim() } : {}),
        }),
      });
      const closed = await res.json().catch(() => ({})) as ShiftRecord & { code?: string };
      if (!res.ok) throw new Error(closed.code || 'CLOSE_FAILED');
      notify({ tone: 'ok', text: text('Shift closed', 'تم إغلاق الوردية') });
      setJustClosed(closed);
      setCountedInput('');
      setCloseNote('');
      const refreshed = await fetchBranch(activeBranch);
      setData(refreshed);
      setFloatInput(formatMajorInput(refreshed.previousClosingCashMinor));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CLOSE_FAILED');
    } finally {
      setBusy(false);
    }
  }

  const branchLabel = (slug: string) => {
    const match = BRANCHES.find((b) => b.slug === slug);
    return match ? (ar ? match.nameAr : match.name) : slug;
  };

  return (
    <section className="ops-shifts" dir={ar ? 'rtl' : 'ltr'} aria-busy={busy}>
      <div className="ops-shift-toolbar">
        {role === 'admin' && (
          <label className="ops-shift-branch-pick">
            <span>{text('Branch', 'الفرع')}</span>
            <select
              value={activeBranch}
              disabled={busy}
              onChange={(e) => onBranchChange(e.target.value as BranchId)}
            >
              {BRANCHES.map((b) => (
                <option key={b.slug} value={b.slug}>{ar ? b.nameAr : b.name}</option>
              ))}
            </select>
          </label>
        )}
        {data && (
          <span className={`ops-pay-badge ${data.openShift ? 'is-cash' : 'is-split'}`}>
            {data.openShift
              ? text('Shift open', 'الوردية مفتوحة')
              : text('Shift closed - ready to open', 'الوردية مغلقة - جاهز للفتح')}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="staff-error">
          {error === 'INVALID_FLOAT'
            ? text('Enter a valid opening float amount.', 'أدخل مبلغ رصيد افتتاحي صحيح.')
            : error === 'INVALID_COUNTED'
              ? text('Enter the counted cash amount to close the shift.', 'أدخل مبلغ النقد المعدود لإغلاق الوردية.')
              : error === 'SHIFT_ALREADY_OPEN'
                ? text('This branch already has an open shift.', 'يوجد وردية مفتوحة بالفعل لهذا الفرع.')
                : text('Could not update shift. Please retry.', 'تعذّر تحديث الوردية. يرجى المحاولة مجدداً.')}
        </p>
      )}

      {justClosed && (
        <div className="ops-shift-just-closed">
          <ShiftReportView shift={justClosed} lang={lang} onPrint={() => window.print()} />
          <div className="ops-shift-actions">
            <button type="button" onClick={() => setJustClosed(null)}>
              {text('Done', 'تم')}
            </button>
          </div>
        </div>
      )}

      {!data && !error && (
        <p className="ops-inline-message">{text('Loading shift status…', 'جارٍ تحميل حالة الوردية…')}</p>
      )}

      {data && !data.openShift && (
        <form className="ops-panel ops-shift-form" onSubmit={handleOpenShift}>
          <div className="ops-shift-head-row">
            <h2>{text('Open day / shift', 'فتح اليوم / الوردية')}</h2>
            <span className="ops-pay-badge is-split">{branchLabel(activeBranch)}</span>
          </div>
          <p className="ops-shift-meta">
            {data.previousClosingCashMinor != null
              ? text(
                  `Prefilled from last closing cash (${formatMinor(data.previousClosingCashMinor, lang)}).`,
                  `مُعبّأ من آخر إغلاق نقدي (${formatMinor(data.previousClosingCashMinor, lang)}).`,
                )
              : text('Enter the cash float in the drawer to start the shift.', 'أدخل الرصيد النقدي في الدرج لبدء الوردية.')}
          </p>
          <label className="staff-tender-reason">
            {text('Opening float (QAR)', 'الرصيد الافتتاحي (ر.ق)')}
            <input
              inputMode="decimal"
              value={floatInput}
              disabled={busy}
              onChange={(e) => setFloatInput(e.target.value)}
            />
          </label>
          <div className="ops-shift-actions">
            <button type="submit" className="primary" disabled={busy}>
              {text('Open shift', 'فتح الوردية')}
            </button>
          </div>
        </form>
      )}

      {data?.openShift && (
        <form className="ops-panel ops-shift-form" onSubmit={handleCloseShift}>
          <div className="ops-shift-head-row">
            <h2>{text('Close day / shift', 'إغلاق اليوم / الوردية')}</h2>
            <span className="ops-pay-badge is-cash">{branchLabel(activeBranch)}</span>
          </div>
          <div className="ops-shift-meta-row">
            <span>{text('Opened:', 'الفتح:')} {formatQatarDateTime(data.openShift.openedAt)} ({data.openShift.openedBy})</span>
            <span>{text('Opening float:', 'الرصيد الافتتاحي:')} <strong dir="ltr">{formatMinor(data.openShift.openingFloatMinor, lang)}</strong></span>
          </div>

          {data.preview && (
            <dl className="ops-shift-grid">
              <div>
                <dt>{text('Orders so far', 'الطلبات حتى الآن')}</dt>
                <dd dir="ltr">{data.preview.orderCount}</dd>
              </div>
              <div>
                <dt>{text('Cash', 'نقد')}</dt>
                <dd dir="ltr">{formatMinor(data.preview.cashMinor, lang)}</dd>
              </div>
              <div>
                <dt>{text('Card', 'بطاقة')}</dt>
                <dd dir="ltr">{formatMinor(data.preview.cardMinor, lang)}</dd>
              </div>
              <div>
                <dt>{text('Website (Sadad)', 'الموقع (سداد)')}</dt>
                <dd dir="ltr">{data.preview.sadadOrderCount} ({formatMinor(data.preview.sadadMinor, lang)})</dd>
              </div>
              <div>
                <dt>{text('Expected cash', 'النقد المتوقع')}</dt>
                <dd dir="ltr"><strong>{formatMinor(data.preview.expectedCashMinor, lang)}</strong></dd>
              </div>
            </dl>
          )}

          <label className="staff-tender-reason">
            {text('Counted cash in drawer (QAR)', 'النقد المعدود في الدرج (ر.ق)')}
            <input
              inputMode="decimal"
              required
              placeholder="0.00"
              value={countedInput}
              disabled={busy}
              onChange={(e) => setCountedInput(e.target.value)}
            />
          </label>
          <label className="staff-tender-reason">
            {text('Note (optional)', 'ملاحظة (اختياري)')}
            <input
              maxLength={300}
              value={closeNote}
              disabled={busy}
              onChange={(e) => setCloseNote(e.target.value)}
            />
          </label>
          <div className="ops-shift-actions">
            <button type="submit" className="primary" disabled={busy || !countedInput.trim()}>
              {text('Close shift', 'إغلاق الوردية')}
            </button>
          </div>
        </form>
      )}

      {role === 'admin' && data?.history && (
        <section className="ops-panel ops-shift-history">
          <h2>{text('Closed shifts', 'الورديات المغلقة')}</h2>
          {data.history.length === 0 ? (
            <p className="ops-inline-message">{text('No closed shifts yet for this branch.', 'لا توجد ورديات مغلقة بعد لهذا الفرع.')}</p>
          ) : (
            <div className="ops-shift-table-wrap">
              <table className="ops-shift-table">
                <thead>
                  <tr>
                    <th>{text('Opened', 'الفتح')}</th>
                    <th>{text('Closed', 'الإغلاق')}</th>
                    <th>{text('Orders', 'الطلبات')}</th>
                    <th>{text('Cash', 'نقد')}</th>
                    <th>{text('Card', 'بطاقة')}</th>
                    <th>{text('Sadad', 'سداد')}</th>
                    <th>{text('Over / Short', 'الفرق')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.history.map((row) => (
                    <tr key={row.id}>
                      <td>{formatQatarDateTime(row.openedAt)}</td>
                      <td>{row.closedAt ? formatQatarDateTime(row.closedAt) : '-'}</td>
                      <td dir="ltr">{row.summary?.orderCount ?? 0}</td>
                      <td dir="ltr">{formatMinor(row.summary?.cashMinor ?? 0, lang)}</td>
                      <td dir="ltr">{formatMinor(row.summary?.cardMinor ?? 0, lang)}</td>
                      <td dir="ltr">{formatMinor(row.summary?.sadadMinor ?? 0, lang)}</td>
                      <td dir="ltr">{row.summary?.overShortMinor != null ? formatMinor(row.summary.overShortMinor, lang) : '-'}</td>
                      <td>
                        <button type="button" className="ops-quiet-button" onClick={() => setSelectedHistory(row)}>
                          {text('View', 'عرض')}
                        </button>{' '}
                        <a className="ops-quiet-button" href={`/cms/shifts/${row.id}`} target="_blank" rel="noreferrer">
                          {text('Print', 'طباعة')}
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selectedHistory && (
            <div className="ops-shift-just-closed">
              <ShiftReportView shift={selectedHistory} lang={lang} onPrint={() => window.print()} />
            </div>
          )}
        </section>
      )}
    </section>
  );
}
