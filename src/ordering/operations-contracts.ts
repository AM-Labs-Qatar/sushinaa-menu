import { z } from 'zod';
import { branchId } from './contracts';
import type { BranchId } from '@/branches/branches';

export const operationsQuery = z.object({
  branch: branchId.optional(), period: z.enum(['today','yesterday','7d','30d','custom']).default('7d'),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
}).strict().refine(q => q.period !== 'custom' || Boolean(q.from && q.to && q.from <= q.to), 'Choose a valid date range');
export type OperationsQuery = z.infer<typeof operationsQuery>;
export type OperationCounts = { received:number; preparing:number; ready:number; active:number; unprinted:number };
/** Slim counts-only payload returned by /api/admin/operations for non-admin staff (no money figures). */
export type OperationsCountsData = { generatedAt:string; range:{from:string;to:string}; counts:OperationCounts };
export type Performance = { orders:number; completed:number; cancelled:number; paidSalesMinor:number; unpaidMinor:number; averageMinor:number; prepMinutes:number|null; acceptMinutes:number|null; collectionMinutes:number|null; timedOrders:number };
export type DailySalesRow = {
  date: string;
  salesCount: number;
  netSalesMinor: number;
  payments: { key: string; label: string; labelAr: string; count: number; amountMinor: number }[];
};
export type OperationsData = OperationsCountsData & {
  metrics:Performance;
  series:{key:string;orders:number;salesMinor:number}[]; hourly:boolean;
  branches:({id:BranchId}&OperationCounts&{orders:number;salesMinor:number})[];
  popular:{dishId:string;name:string;nameAr:string;quantity:number}[];
  attention:{kind:'received'|'ready'|'unprinted';count:number;oldestAt:string|null}[];
  dailySales: DailySalesRow[];
  salesPayments: DailySalesRow['payments'];
  salesConvention: string;
  salesChannels: { key: string; label: string; labelAr: string; salesCount: number; netSalesMinor: number; shareBps: number }[];
};
export const expandViews = ['menu', 'branches', 'service', 'ledger', 'payments'] as const;
export type ExpandView = (typeof expandViews)[number];
export type MenuPerformanceRow = {
  dishId: string; name: string; nameAr: string;
  categoryId: string; categoryName: string; categoryNameAr: string;
  quantity: number; revenueMinor: number; sharePct: number;
};
export type MenuPerformanceData = {
  view: 'menu'; generatedAt: string; range: { from: string; to: string };
  categories: { id: string; name: string; nameAr: string }[];
  rows: MenuPerformanceRow[];
  totals: { quantity: number; revenueMinor: number };
};
export type BranchComparisonRow = {
  id: BranchId;
  paidSalesMinor: number; orders: number; paidOrders: number; averageMinor: number;
  onlineOrders: number; staffOrders: number;
  cashMinor: number; cardSadadMinor: number;
  cancelledVoided: number; avgPrepMinutes: number | null;
};
export type BranchComparisonData = {
  view: 'branches'; generatedAt: string; range: { from: string; to: string };
  rows: BranchComparisonRow[];
};
export type ServiceBranchRow = {
  id: BranchId; acceptMinutes: number | null; prepMinutes: number | null; collectionMinutes: number | null;
  timedOrders: number; busiestHour: string | null; busiestHourOrders: number;
};
export type ServiceHourRow = { hour: string; orders: number; salesMinor: number };
export type SlowOrderRow = {
  orderId: string; orderNumber: number | null; branchId: BranchId; channel: 'online' | 'staff';
  acceptMinutes: number | null; prepMinutes: number | null; collectionMinutes: number | null; totalMinutes: number;
};
export type ServiceExpandData = {
  view: 'service'; generatedAt: string; range: { from: string; to: string };
  branches: ServiceBranchRow[]; hours: ServiceHourRow[]; slowest: SlowOrderRow[];
};
export type LedgerRow = {
  key: string; orders: number; grossSalesMinor: number; couponDiscountsMinor: number;
  voidsRefundsMinor: number; netSalesMinor: number;
};
export type LedgerExpandData = {
  view: 'ledger'; generatedAt: string; range: { from: string; to: string }; hourly: boolean;
  rows: LedgerRow[];
};
export type PaymentsExpandData = {
  view: 'payments'; generatedAt: string; range: { from: string; to: string };
  convention: string; rows: DailySalesRow[]; totals: DailySalesRow;
  tables: { id: string; title: string; titleAr: string; note: string | null; noteAr: string | null; columns: { label: string; labelAr: string; kind: string }[]; rows: { values: Array<string | number>; total?: boolean; kinds?: string[] }[] }[];
};
export type OperationsExpandData = MenuPerformanceData | BranchComparisonData | ServiceExpandData | LedgerExpandData | PaymentsExpandData;
