"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BRANCHES } from "@/branches/branches";
import { formatQatarDateTime } from "@/lib/datetime";
import { nationalPhone } from "@/ordering/checkout/validation";
import { formatOrderNumber } from "@/ordering/order-number";
import { useModal } from "./Fields";
import { StatusBadge } from "./StatusBadge";

type PaymentRow = {
  orderId: string;
  orderNumber: number | null;
  branchId: string;
  status: string;
  amountMinor: number;
  currency: string;
  provider: string;
  reference: string | null;
  recordedAt: string;
  customerName: string;
  customerPhone: string;
  paymentAttention: string | null;
};

type List = { rows: PaymentRow[]; more: boolean; stuckSadadCount: number };
type Detail = {
  orderId: string;
  orderNumber: number | null;
  branchId: string;
  status: string;
  amountMinor: number;
  currency: string;
  provider: string;
  reference: string | null;
  recordedAt: string;
  customerName: string;
  customerPhone: string;
  paymentAttention: string | null;
  history: Array<{
    kind: string;
    status: string;
    reference: string | null;
    amountMinor: number | null;
    at: string;
    provider: string;
  }>;
};

function money(minor: number) {
  return `${(minor / 100).toFixed(2)} QAR`;
}

function localPhone(phone: string) {
  return nationalPhone(phone) || "—";
}

function statusLabel(status: string) {
  return status.replace(/_/g, " ");
}

function attentionLabel(attention: string | null) {
  if (attention === "late_paid") return "Late paid — needs manual refund";
  if (attention === "voided_paid")
    return "Paid on voided order — needs manual refund";
  if (attention === "amount_mismatch") return "Amount mismatch — review";
  if (attention === "mode_mismatch")
    return "Mode mismatch — test payment in production";
  if (attention === "live_money_in_dev")
    return "Live payment in dev — review & manual refund";
  return attention ? attention.replace(/_/g, " ") : null;
}

function capturedMinor(history: Detail["history"]) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const event = history[i];
    if (event.status === "paid" && event.amountMinor != null)
      return event.amountMinor;
  }
  return null;
}

function PaymentDetailDialog({
  detail,
  busy,
  onClose,
}: {
  detail: Detail;
  busy: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModal(ref);
  const captured = capturedMinor(detail.history);
  const title =
    detail.orderNumber != null
      ? formatOrderNumber(detail.orderNumber)
      : detail.orderId;
  return (
    <dialog
      ref={ref}
      className="payments-dialog"
      aria-labelledby="payment-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="admin-dialog-head">
        <h2 id="payment-dialog-title">{title}</h2>
        <button type="button" disabled={busy} onClick={onClose}>
          Close
        </button>
      </header>
      <div className="admin-dialog-body payments-dialog-body">
        <dl className="payments-facts">
          <div>
            <dt>Status</dt>
            <dd>
              <StatusBadge status={detail.status}>
                {statusLabel(detail.status)}
              </StatusBadge>
            </dd>
          </div>
          {attentionLabel(detail.paymentAttention) && (
            <div>
              <dt>Attention</dt>
              <dd className="staff-error" role="status">
                {attentionLabel(detail.paymentAttention)}
              </dd>
            </div>
          )}
          <div>
            <dt>Order total</dt>
            <dd dir="ltr">{money(detail.amountMinor)}</dd>
          </div>
          {captured != null && captured !== detail.amountMinor && (
            <div>
              <dt>Captured</dt>
              <dd dir="ltr">{money(captured)}</dd>
            </div>
          )}
          <div>
            <dt>Provider</dt>
            <dd>{detail.provider}</dd>
          </div>
          <div>
            <dt>Reference</dt>
            <dd dir="ltr">{detail.reference || "—"}</dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd>
              {BRANCHES.find((b) => b.slug === detail.branchId)?.name ??
                detail.branchId}
            </dd>
          </div>
          <div>
            <dt>When</dt>
            <dd>{formatQatarDateTime(detail.recordedAt)}</dd>
          </div>
          <div>
            <dt>Customer</dt>
            <dd>
              {detail.customerName} ·{" "}
              <span dir="ltr">{localPhone(detail.customerPhone)}</span>
            </dd>
          </div>
        </dl>
        <section className="payments-history" aria-label="Payment history">
          <h3>Payment history</h3>
          <ol>
            {detail.history.map((h, i) => (
              <li key={`${h.at}-${i}`}>
                <time>{formatQatarDateTime(h.at)}</time>
                {" · "}
                <StatusBadge status={h.status}>
                  {statusLabel(h.status)}
                </StatusBadge>
                {" · "}
                {h.kind === "late_paid"
                  ? "late paid — needs manual refund"
                  : h.kind}
                {h.provider ? ` · ${h.provider}` : ""}
                {h.reference ? ` · ${h.reference}` : ""}
                {h.amountMinor != null ? ` · ${money(h.amountMinor)}` : ""}
              </li>
            ))}
            {detail.history.length === 0 && <li>No ledger events yet.</li>}
          </ol>
        </section>
      </div>
    </dialog>
  );
}

/** Admin-only ledger of online pickup payments (Sadad / mock). No refunds. */
export function Payments({
  active,
  intent,
  branch,
}: {
  active: boolean;
  intent?: { orderId?: string; key?: number };
  branch: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState("");
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "50" });
    if (status) params.set("status", status);
    if (branch) params.set("branchId", branch);
    fetch(`/api/admin/payments?${params}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) {
          router.push("/admin/login");
          return;
        }
        const body = (await response.json()) as List & { code?: string };
        if (!response.ok) {
          setError(body.code || "LOAD_FAILED");
          return;
        }
        setData(body);
        setError("");
      })
      .catch((e: unknown) => {
        if (e instanceof DOMException && e.name === "AbortError") return;
        setError("LOAD_FAILED");
      });
    return () => controller.abort();
  }, [active, status, branch, router, revision]);

  async function openDetail(orderId: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/payments/${orderId}`, {
        cache: "no-store",
      });
      if (response.status === 401) {
        router.push("/admin/login");
        return;
      }
      const body = (await response.json()) as Detail & { code?: string };
      if (!response.ok) {
        setError(body.code || "LOAD_FAILED");
        return;
      }
      setDetail(body);
    } catch {
      setError("LOAD_FAILED");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!active || !intent?.orderId) return;
    let cancelled = false;
    const orderId = intent.orderId;
    void fetch(`/api/admin/payments/${orderId}`, { cache: "no-store" })
      .then(async (response) => {
        if (cancelled) return;
        if (response.status === 401) {
          router.push("/admin/login");
          return;
        }
        const body = (await response.json()) as Detail & { code?: string };
        if (cancelled) return;
        if (!response.ok) {
          setError(body.code || "LOAD_FAILED");
          return;
        }
        setDetail(body);
      })
      .catch(() => {
        if (!cancelled) setError("LOAD_FAILED");
      });
    return () => {
      cancelled = true;
    };
  }, [active, intent?.orderId, intent?.key, router]);

  if (!active) return null;

  return (
    <section className="staff-orders" dir="ltr" aria-busy={busy}>
      <form className="staff-filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          Status
          <select
            aria-label="Payment status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="awaiting_payment">Awaiting payment</option>
            <option value="processing">Processing</option>
            <option value="paid">Paid</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            <option value="expired">Expired</option>
          </select>
        </label>
        <button type="button" onClick={() => setRevision((n) => n + 1)}>
          Refresh
        </button>
      </form>

      {error && (
        <div role="alert" className="staff-error">
          Unable to load payments.{" "}
          <button type="button" onClick={() => setRevision((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}

      {data && data.stuckSadadCount > 0 && (
        <div
          role="alert"
          className="staff-error"
          data-stuck-sadad={data.stuckSadadCount}
        >
          Stuck Sadad orders: {data.stuckSadadCount} placed online payment
          {data.stuckSadadCount === 1 ? "" : "s"} older than 60 minutes with no
          paid fact.
        </div>
      )}

      {data && data.rows.length === 0 && (
        <p className="staff-empty">No online pickup payments yet.</p>
      )}

      {data && data.rows.length > 0 && (
        <div className="staff-order-list">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Branch</th>
                <th>Customer</th>
                <th>Amount</th>
                <th>Provider</th>
                <th>Status</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr
                  key={row.orderId}
                  className="staff-row-open"
                  tabIndex={0}
                  onClick={() => void openDetail(row.orderId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void openDetail(row.orderId);
                    }
                  }}
                >
                  <td dir="ltr">
                    {row.orderNumber != null
                      ? formatOrderNumber(row.orderNumber)
                      : "—"}
                  </td>
                  <td>
                    {BRANCHES.find((b) => b.slug === row.branchId)?.name ??
                      row.branchId}
                  </td>
                  <td className="staff-customer">
                    {row.customerName}
                    <br />
                    <span dir="ltr">{localPhone(row.customerPhone)}</span>
                  </td>
                  <td dir="ltr">{money(row.amountMinor)}</td>
                  <td>{row.provider}</td>
                  <td>
                    <StatusBadge status={row.status}>
                      {statusLabel(row.status)}
                    </StatusBadge>
                    {attentionLabel(row.paymentAttention) && (
                      <div className="staff-error" style={{ marginTop: 4 }}>
                        {attentionLabel(row.paymentAttention)}
                      </div>
                    )}
                  </td>
                  <td>
                    <time dateTime={row.recordedAt}>
                      {formatQatarDateTime(row.recordedAt)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.more && (
            <p className="staff-more">
              More rows available. Narrow the filters.
            </p>
          )}
        </div>
      )}

      {detail && (
        <PaymentDetailDialog
          detail={detail}
          busy={busy}
          onClose={() => setDetail(null)}
        />
      )}
    </section>
  );
}
