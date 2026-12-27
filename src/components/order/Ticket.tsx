import type { TicketModel } from "@/ordering/ticket";
import {
  kitchenCopyBanner,
  type KitchenCopyRole,
} from "@/ordering/print-copies";
import {
  OrderBarcode,
  ThermalBrand,
  ThermalColumns,
  ThermalPaper,
  ThermalWho,
} from "./ThermalPaper";

export function Ticket({
  model,
  logo,
  copyRole,
}: {
  model: TicketModel;
  logo?: string;
  copyRole?: KitchenCopyRole;
}) {
  return (
    <ThermalPaper orderId={model.id}>
      {copyRole && (
        <p className="ticket-banner" data-copy-role={copyRole}>
          {kitchenCopyBanner(copyRole)}
        </p>
      )}
      {model.amended && (
        <p className="ticket-banner">
          AMENDED · <span lang="ar">معدّل</span>
        </p>
      )}
      {model.reprint && <p className="ticket-banner">{model.reprint}</p>}
      {model.amended && model.changes.length > 0 && (
        <section className="ticket-changes" aria-label="Changes">
          <p className="ticket-changes-title">
            Changes · <span lang="ar">التعديلات</span>
          </p>
          <ul>
            {model.changes.map((change, index) => (
              <li key={index}>{change}</li>
            ))}
          </ul>
        </section>
      )}
      <ThermalBrand
        branchName={model.branchName}
        branchPhone={model.branchPhone ?? undefined}
        logo={logo}
      />
      <ThermalWho
        number={model.orderNumber || model.id.slice(-8)}
        numberAttr={model.orderNumber}
        customer={model.customer}
        phone={model.phone}
        car={model.car}
        brand={model.brand}
        vehicle={model.vehicle}
        fulfilment={model.fulfilment}
        channel={model.channel}
        note={model.instructions}
      />
      <ThermalColumns />
      <ul>
        {model.groups
          .flatMap((group) => group.lines)
          .map((line, index) => (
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
              <span className="thermal-amount">
                {line.amount ?? line.total}
              </span>
            </li>
          ))}
      </ul>
      <hr className="thermal-rule" />
      <div className="thermal-row">
        <span>
          <span lang="ar">المجموع الفرعي</span>
          <br />
          Sub Total
        </span>
        <span>{model.subtotal} QAR</span>
      </div>
      {Number(model.discount) > 0 && (
        <div className="thermal-row">
          <span>
            Discount · <span lang="ar">الخصم</span>
          </span>
          <span>−{model.discount} QAR</span>
        </div>
      )}
      <hr className="thermal-rule" />
      <div className="thermal-row thermal-total ticket-total">
        <span>
          <span lang="ar">المبلغ المستحق</span>
          <br />
          AMOUNT DUE
        </span>
        <strong>{model.amountDue} QAR</strong>
      </div>
      <p>{model.payment}</p>
      <hr className="thermal-rule" />
      <footer className="thermal-footer">
        <p>{model.placed}</p>
        <p className="thermal-thanks">
          Thank you · <span lang="ar">شكراً لكم</span>
        </p>
        <OrderBarcode value={model.reference} />
      </footer>
    </ThermalPaper>
  );
}
