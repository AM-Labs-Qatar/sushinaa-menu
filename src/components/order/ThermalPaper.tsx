import type { ReactNode } from "react";

// 80mm roll with a 72mm printable area. Reset the app's full-height document:
// otherwise print drivers can append a viewport (or an A4 page) of blank paper.
const standalonePageCss = `
@page { size: 80mm auto; margin: 0; }
html:has(.ticket-sheet), body:has(.ticket-sheet) { width: 80mm; min-width: 0; height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; color-scheme: light; background: var(--color-white) !important; color: var(--color-black); }
body:has(.ticket-sheet) > .skip-link { display: none !important; }
@media print {
  html:has(.ticket-sheet), body:has(.ticket-sheet) { overflow: visible !important; }
  .ticket-sheet { margin: 0 !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;

const sheetCss = `
.ticket-sheet { box-sizing: border-box; width: 80mm; max-width: 80mm; margin: 0; padding: 4mm; color: var(--color-black); background: var(--color-white); font: 10.5pt/1.3 Arial, Helvetica, sans-serif; overflow-wrap: anywhere; text-align: left; }
.ticket-sheet * { box-sizing: border-box; }
.ticket-sheet p, .ticket-sheet h1, .ticket-sheet h2 { margin: 0; }
.ticket-sheet [lang="ar"] { font-family: var(--font-arabic), Tahoma, Arial, sans-serif; font-weight: 500; }
.ticket-sheet ul { list-style: none; margin: 0; padding: 0; }
.thermal-brand { text-align: center; margin-bottom: 1.5mm; }
.thermal-logo { display: block; width: 38mm; height: 36.5mm; object-fit: contain; margin: 0 auto 2mm; filter: grayscale(1) contrast(4); }
.ticket-sheet .thermal-brand h1 { font-size: 15pt; font-weight: 500; line-height: 1.2; }
.thermal-branch { margin-top: 0.3mm !important; font-size: 10pt; }
.thermal-who { margin: 0.5mm 0 1.5mm; text-align: center; }
.thermal-customer { text-align: left; }
.thermal-who-row { display: flex; justify-content: space-between; align-items: baseline; gap: 3mm; width: 100%; }
.thermal-customer > p { margin: 0.2mm 0; }
.thermal-car { overflow-wrap: normal; word-break: normal; }
.thermal-source { display: flex; justify-content: space-between; align-items: baseline; gap: 4mm; margin: 1mm 0 0; font-size: 10pt; text-align: left; }
.ticket-number-label { margin: 0; font-size: 8.5pt; font-weight: 700; letter-spacing: .03em; line-height: 1.2; }
.ticket-sheet .ticket-number { font-size: 32pt; font-weight: 700; line-height: 0.95; margin: 0.2mm 0 1mm; letter-spacing: .02em; }
.thermal-rule, .ticket-sheet .receipt-rule { border: 0; border-top: 1px dashed var(--color-black); margin: 2.5mm 0; }
.thermal-columns, .thermal-line { display: grid; grid-template-columns: 9mm minmax(0,1fr) 18mm; gap: 2mm; align-items: start; }
.thermal-columns { padding: 1mm 0; font-size: 9.5pt; border-block: 1px dashed var(--color-black); margin: 2mm 0; }
.thermal-columns > :last-child, .thermal-amount { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.thermal-columns span { display: block; white-space: nowrap; }
.thermal-line { padding: 1.5mm 0; break-inside: avoid; }
.thermal-line-name { font-weight: 500; }
.thermal-line-ar { font-size: 9pt; line-height: 1.45; text-align: left; }
.ticket-sheet .thermal-category { margin-top: 2mm; font-size: 9pt; font-weight: 700; }
.thermal-options, .thermal-note { margin-top: .6mm !important; font-size: 9.5pt; }
.thermal-note { font-weight: 700; }
.thermal-void { text-decoration: line-through; }
.thermal-row, .ticket-sheet .receipt-row { display: flex; align-items: baseline; justify-content: space-between; gap: 3mm; }
.thermal-row > :first-child, .ticket-sheet .receipt-row > :first-child { flex: 1; min-width: 0; }
.thermal-row > :last-child, .ticket-sheet .receipt-row > :last-child { flex: none; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.thermal-total { font-size: 12pt; }
.thermal-footer { margin-top: 3mm; font-size: 9pt; }
.thermal-thanks { text-align: center; margin: 2mm 0 !important; }
.thermal-barcode { display: block; width: 64mm; height: 12mm; margin: 2mm auto 0; }
.thermal-reference { text-align: center; font-size: 9pt; letter-spacing: .5pt; }
.ticket-sheet .ticket-banner { text-align: center; font-weight: 700; margin: 0 0 2mm; }
.cashier-out-slip { font-size: 9pt; line-height: 1.25; }
.cashier-out-slip .thermal-row { gap: 2mm; }
.cashier-out-slip .thermal-brand h1 { font-size: 14pt; }
.cashier-out-section { margin: 0 0 1mm; font-weight: 700; }
.cashier-out-pay { display: grid; grid-template-columns: minmax(0, 1fr) 22mm 18mm; column-gap: 2mm; align-items: baseline; font-size: 8.5pt; }
.cashier-out-pay > :first-child { white-space: nowrap; }
.cashier-out-pay > :nth-child(2), .cashier-out-pay > :nth-child(3) { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.cashier-out-pay-head { font-weight: 700; margin-bottom: 0.5mm; }
.ticket-sheet .ticket-changes { border: 1px dashed currentColor; padding: 1.5mm 2mm; margin: 0 0 2.5mm; font-size: 9pt; }
.ticket-sheet .ticket-changes-title { font-weight: 700; margin: 0 0 1mm; text-transform: uppercase; letter-spacing: 0.04em; }
.ticket-sheet .ticket-changes ul { margin: 0; padding-inline-start: 4mm; list-style: disc; }
.ticket-sheet .ticket-changes li { margin: 0.5mm 0; }
.ticket-sheet .receipt-note { margin: .5mm 0 1mm; font-size: 9pt; }
.ticket-sheet .receipt-void { text-decoration: line-through; }
`;

export const thermalDocumentCss = `${standalonePageCss}\n${sheetCss}`;

// Runs in the isolated print frame as well as the standalone receipt page.
// Refit after fonts/images load, and again immediately before the print dialog.
export const fitTicketScript = `function fitTicket(){var sheet=document.querySelector('.ticket-sheet');if(!sheet)return;var mm=Math.ceil(sheet.getBoundingClientRect().height*25.4/96)+2;var style=document.getElementById('ticket-page-size')||document.createElement('style');style.id='ticket-page-size';style.textContent='@page{size:80mm '+mm+'mm;margin:0}';document.head.appendChild(style);}function readyTicket(){Promise.all([document.fonts?document.fonts.ready:Promise.resolve()].concat(Array.from(document.images).map(function(img){return img.decode?img.decode().catch(function(){}):Promise.resolve();}))).then(fitTicket);}if(document.readyState==='complete')readyTicket();else window.addEventListener('load',readyTicket);window.addEventListener('beforeprint',fitTicket);`;

export function ThermalPaper({
  children,
  orderId,
  embedded = false,
}: {
  children: ReactNode;
  orderId?: string;
  embedded?: boolean;
}) {
  if (embedded) {
    return (
      <article
        className="ticket-sheet is-embedded"
        dir="ltr"
        data-order-id={orderId}
      >
        <style>{sheetCss}</style>
        {children}
      </article>
    );
  }
  return (
    <article className="ticket-sheet" dir="ltr" data-order-id={orderId}>
      <style>{thermalDocumentCss}</style>
      <script dangerouslySetInnerHTML={{ __html: fitTicketScript }} />
      {children}
    </article>
  );
}
export function ThermalBrand({
  branchName,
  branchPhone,
  logo = "/brand/logo.svg",
}: {
  branchName: string;
  branchPhone?: string;
  logo?: string;
}) {
  return (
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
      <p className="thermal-branch">
        {branchPhone ? `${branchName} - ${branchPhone}` : branchName}
      </p>
    </header>
  );
}
export function ThermalWho({
  number,
  numberAttr,
  customer,
  phone,
  car,
  brand,
  vehicle,
  fulfilment,
  note,
  channel = "Website order",
}: {
  number: string;
  numberAttr?: string;
  customer: string;
  phone: string;
  car: string;
  brand: string;
  vehicle: string;
  fulfilment: string;
  note?: string;
  /** Empty for Staff POS — kitchen should not see "Website order". */
  channel?: string;
}) {
  const who = Boolean(customer || phone);
  return (
    <section className="thermal-who">
      <p className="ticket-number-label">
        Order number · <span lang="ar">رقم الطلب</span>
      </p>
      <p className="ticket-number" data-order-number={numberAttr}>
        {number}
      </p>
      <div className="thermal-customer">
        {who && (
          <p className="thermal-who-row">
            <span>{customer}</span>
            <span dir="ltr">{phone}</span>
          </p>
        )}
        {(car || brand) && (
          <p className="thermal-who-row thermal-car">
            <strong>Car Number:{car ? ` ${car}` : ""}</strong>
            {brand && <span>{brand}</span>}
          </p>
        )}
        {vehicle && <p className="thermal-car">{vehicle}</p>}
        {note && (
          <p className="thermal-note" dir="auto">
            {note}
          </p>
        )}
      </div>
      <p className="thermal-source">
        {channel ? <span>{channel}</span> : null}
        <span>{fulfilment}</span>
      </p>
    </section>
  );
}
export function ThermalColumns() {
  return (
    <div className="thermal-columns">
      <div>
        <span lang="ar">الكمية</span>Qty
      </div>
      <div>
        <span lang="ar">الاسم</span>Name
      </div>
      <div>
        <span lang="ar">المجموع</span>Amount
      </div>
    </div>
  );
}

// Code 39 digit patterns; a barcode is an order reference, never customer contact.
const bars: Record<string, string> = {
  "0": "nnnwwnwnn",
  "1": "wnnwnnnnw",
  "2": "nnwwnnnnw",
  "3": "wnwwnnnnn",
  "4": "nnnwwnnnw",
  "5": "wnnwwnnnn",
  "6": "nnwwwnnnn",
  "7": "nnnwnnwnw",
  "8": "wnnwnnwnn",
  "9": "nnwwnnwnn",
  "*": "nwnnwnwnn",
};
export function OrderBarcode({ value }: { value: string }) {
  if (!/^\d+$/.test(value)) return null;
  let x = 10;
  const rects: ReactNode[] = [];
  for (const [characterIndex, character] of Array.from(
    `*${value}*`,
  ).entries()) {
    Array.from(bars[character]).forEach((bar, index) => {
      const width = bar === "w" ? 2.5 : 1;
      if (index % 2 === 0)
        rects.push(
          <rect
            key={`${characterIndex}-${index}`}
            x={x}
            y="0"
            width={width}
            height="40"
          />,
        );
      x += width;
    });
    x += 1;
  }
  return (
    <>
      <svg
        className="thermal-barcode"
        role="img"
        aria-label={`Order reference ${value}`}
        viewBox={`0 0 ${x + 10} 40`}
        preserveAspectRatio="none"
        fill="var(--color-black)"
      >
        {rects}
      </svg>
      <p className="thermal-reference">{value}</p>
    </>
  );
}
