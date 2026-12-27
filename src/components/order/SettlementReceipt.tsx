import type { SettlementReceiptModel } from "@/ordering/settlement-receipt";
import {
  OrderBarcode,
  ThermalBrand,
  ThermalColumns,
  ThermalPaper,
} from "./ThermalPaper";

export function SettlementReceipt({
  model,
  logo,
}: {
  model: SettlementReceiptModel;
  logo?: string;
}) {
  return (
    <ThermalPaper orderId={model.id}>
      <p className="ticket-banner" data-copy-role="settlement">
        {model.banner}
      </p>
      <ThermalBrand
        branchName={model.branchName}
        branchPhone={model.branchPhone ?? undefined}
        logo={logo}
      />
      <section className="thermal-who">
        <p className="ticket-number-label">
          Order number · <span lang="ar">رقم الطلب</span>
        </p>
        <p className="ticket-number" data-order-number={model.orderNumber}>
          {model.orderNumber}
        </p>
        <div className="thermal-customer">
          {model.plate && (
            <p className="thermal-who-row">
              <span>Plate</span>
              <span dir="ltr">{model.plate}</span>
            </p>
          )}
          {model.phone && (
            <p className="thermal-who-row">
              <span>Phone</span>
              <span dir="ltr">{model.phone}</span>
            </p>
          )}
          <p className="thermal-who-row">
            <span>Cashier</span>
            <span>{model.cashier}</span>
          </p>
          <p className="thermal-who-row">
            <span>Settled</span>
            <span>{model.settledAt}</span>
          </p>
        </div>
      </section>
      <ThermalColumns />
      <ul>
        {model.lines.map((line, index) => (
          <li
            key={index}
            className={`thermal-line${line.voided ? " thermal-void" : ""}`}
          >
            <span>{line.quantity}</span>
            <div>
              <p className="thermal-line-name">{line.name}</p>
              {line.nameAr && (
                <p className="thermal-line-ar" lang="ar" dir="rtl">
                  {line.nameAr}
                </p>
              )}
              {line.options && (
                <p className="thermal-options">{line.options}</p>
              )}
              {line.note && (
                <p className="thermal-note" dir="auto">
                  {line.note}
                </p>
              )}
            </div>
            <span className="thermal-amount">{line.total}</span>
          </li>
        ))}
      </ul>
      <hr className="thermal-rule" />
      <div className="thermal-row">
        <span>Sub Total</span>
        <span>{model.subtotal} QAR</span>
      </div>
      {Number(model.discount) > 0 && (
        <div className="thermal-row">
          <span>Discount</span>
          <span>−{model.discount} QAR</span>
        </div>
      )}
      <hr className="thermal-rule" />
      <div className="thermal-row thermal-total">
        <span>TOTAL</span>
        <strong>{model.total}</strong>
      </div>
      <div className="thermal-row">
        <span>Payment method</span>
        <span>{model.paymentMethod}</span>
      </div>
      <div className="thermal-row">
        <span>Amount</span>
        <span>{model.paymentAmount} QAR</span>
      </div>
      <div className="thermal-row">
        <span>Status</span>
        <span>{model.settlementStatus}</span>
      </div>
      {model.received && (
        <div className="thermal-row">
          <span>Received</span>
          <span>{model.received} QAR</span>
        </div>
      )}
      {model.changeDue && (
        <div className="thermal-row">
          <span>Change due</span>
          <span>{model.changeDue} QAR</span>
        </div>
      )}
      {model.tenders.map((line, index) => (
        <div key={index} className="thermal-row">
          <span>Tender</span>
          <span>{line}</span>
        </div>
      ))}
      {model.cardLast4 && (
        <div className="thermal-row">
          <span>Card</span>
          <span dir="ltr">····{model.cardLast4}</span>
        </div>
      )}
      <hr className="thermal-rule" />
      <footer className="thermal-footer">
        <p>Placed {model.placed}</p>
        <p className="thermal-thanks">
          Payment reference · <span lang="ar">مرجع الدفع</span>
        </p>
        <OrderBarcode value={model.reference} />
      </footer>
    </ThermalPaper>
  );
}
