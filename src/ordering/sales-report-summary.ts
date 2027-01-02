export type SalesReportSummaryTotals = {
  salesCount: number;
  grossSalesMinor: number;
  itemDiscountMinor: number;
  complimentaryMinor: number;
  orderDiscountMinor: number;
  couponMinor: number;
  discountsAndCompsMinor: number;
  netSalesMinor: number;
  averagePerSaleMinor: number;
};

export type SalesReportSummaryLine = {
  label: string;
  amountMinor?: number;
  count?: number;
};

/** Sales summary lines kept for callers that still read the shared totals. */
export function salesReportSummary(totals: SalesReportSummaryTotals): SalesReportSummaryLine[] {
  return [
    { label: 'Gross sales', amountMinor: totals.grossSalesMinor },
    { label: 'Less item discounts', amountMinor: totals.itemDiscountMinor },
    { label: 'Less complimentary items', amountMinor: totals.complimentaryMinor },
    { label: 'Less order discounts', amountMinor: totals.orderDiscountMinor },
    { label: 'Less coupons', amountMinor: totals.couponMinor },
    { label: 'Total discounts and comps', amountMinor: totals.discountsAndCompsMinor },
    { label: 'Net sales', amountMinor: totals.netSalesMinor },
    { label: 'Number of sales', count: totals.salesCount },
    { label: 'Average sale', amountMinor: totals.averagePerSaleMinor },
  ];
}
