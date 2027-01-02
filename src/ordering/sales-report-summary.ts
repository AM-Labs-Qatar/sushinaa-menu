export type SalesReportSummaryTotals = {
  salesCount: number;
  grossSalesMinor: number;
  itemDiscountMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  finalSalesMinor: number;
  averagePerSaleMinor: number;
};

export type SalesReportSummaryLine = {
  label: string;
  amountMinor?: number;
  count?: number;
};

/** Receipt summary shared by PDF, CSV and the 80mm print page. Complimentary items are included in item discounts. */
export function salesReportSummary(totals: SalesReportSummaryTotals): SalesReportSummaryLine[] {
  return [
    { label: 'Gross sales (before discounts)', amountMinor: totals.grossSalesMinor },
    { label: 'Item discounts', amountMinor: totals.itemDiscountMinor },
    { label: 'Order discounts', amountMinor: totals.orderDiscountMinor },
    { label: 'Coupons', amountMinor: totals.couponMinor },
    { label: 'Final sales (QAR)', amountMinor: totals.finalSalesMinor },
    { label: 'Number of sales', count: totals.salesCount },
    { label: 'Average per sale', amountMinor: totals.averagePerSaleMinor },
  ];
}
