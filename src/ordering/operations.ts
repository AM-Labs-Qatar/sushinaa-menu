import type { DbRow, SqlStatement } from '@/cms/sql';
import { db } from '@/cms/db';
import { initOrders } from './checkout/repository';
import { branchClause, type BranchScope } from './scope';
import { CMS_KITCHEN, NOT_CANCELLED, NOT_VOIDED } from './visibility';
import type { BranchId } from '@/branches/branches';
import type { OperationsCountsData, OperationsData, OperationsQuery } from './operations-contracts';
import { activeStatuses, staffGroups, statusInSql } from './status';
import { dashboardRange, operationScope, qatarDate } from './operations-calendar';
import { cachedSalesReport, dashboardSalesPeriod } from './sales-report-cache';

export { dashboardRange, operationRange, operationScope, qatarDate } from './operations-calendar';

const DAY = 86400000;
const n=(row:DbRow|undefined,key:string)=>Number(row?.[key]??0);
const minutes=(row:DbRow|undefined,key:string)=>row?.[key]==null?null:Math.round(Number(row[key])*10)/10;
const active=statusInSql(activeStatuses);
const valid=NOT_CANCELLED;
const paid=`paid_at IS NOT NULL AND ${valid}`;
/** Shared live-queue count columns: one owner for admin dashboard and staff counts-only endpoint. */
const LIVE_COUNTS_SQL=`SUM(${statusInSql(staffGroups.received)}) received, SUM(${statusInSql(staffGroups.preparing)}) preparing, SUM(status='ready') ready, SUM(${active}) active, SUM(print_count=0 AND ${active}) unprinted`;

export async function operationsCounts(
  scope: BranchScope,
  query: OperationsQuery,
  now = new Date(),
): Promise<OperationsCountsData> {
  await initOrders();
  const selected = operationScope(scope, query.branch);
  const branch = branchClause(selected);
  const range = dashboardRange(query, now);
  const live = `${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED}`;
  const liveRows = await db.execute({
    sql: `SELECT ${LIVE_COUNTS_SQL} FROM orders WHERE ${live}`,
    args: branch.args,
  });
  const row = liveRows.rows[0];
  return {
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to },
    counts: {
      received: n(row, 'received'),
      preparing: n(row, 'preparing'),
      ready: n(row, 'ready'),
      active: n(row, 'active'),
      unprinted: n(row, 'unprinted'),
    },
  };
}

export async function operations(scope:BranchScope,query:OperationsQuery,now=new Date()):Promise<OperationsData>{
  await initOrders();
  const selected=operationScope(scope,query.branch),branch=branchClause(selected),range=dashboardRange(query,now);
  // Voided orders are out of net sales, live counts, series, branch sales
  // and popular items; they live in the admin voided view instead.
  const live=`${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED}`;
  const where=`${live} AND created_at>=? AND created_at<?`;
  const args=[...branch.args,range.start,range.end];
  const bucket=range.hourly?"strftime('%H',datetime(created_at,'+3 hours'))":"strftime('%Y-%m-%d',datetime(created_at,'+3 hours'))";
  const requests:SqlStatement[]=[
    {sql:`SELECT COUNT(*) orders, SUM(status='completed') completed, SUM(status IN ('cancelled','refunded')) cancelled,
      SUM(CASE WHEN ${paid} THEN total_minor ELSE 0 END) sales,
      SUM(CASE WHEN ${valid} AND paid_at IS NULL THEN total_minor ELSE 0 END) unpaid,
      AVG(CASE WHEN ${valid} THEN total_minor END) average FROM orders WHERE ${where}`,args},
    {sql:`SELECT branch_id, ${LIVE_COUNTS_SQL},
      MIN(CASE WHEN ${statusInSql(staffGroups.received)} THEN COALESCE(paid_at,created_at) END) oldest_received,
      MIN(CASE WHEN status='ready' THEN COALESCE((SELECT MAX(at) FROM audit WHERE entity_type='order' AND entity_id=orders.id AND action='order.status' AND json_extract(diff,'$.status.to')='ready'),updated_at) END) oldest_ready FROM orders WHERE ${live} GROUP BY branch_id`,args:branch.args},
    {sql:`SELECT ${bucket} bucket,COUNT(*) orders,SUM(CASE WHEN ${paid} THEN total_minor ELSE 0 END) sales FROM orders WHERE ${where} GROUP BY bucket ORDER BY bucket`,args},
    {sql:`SELECT branch_id,COUNT(*) orders,SUM(CASE WHEN ${paid} THEN total_minor ELSE 0 END) sales FROM orders WHERE ${where} GROUP BY branch_id`,args},
    {sql:`WITH times AS (SELECT o.id,COALESCE(o.paid_at,o.created_at) started,
      MIN(CASE WHEN json_extract(a.diff,'$.status.to') IN ('accepted','preparing') THEN a.at END) accepted,
      MIN(CASE WHEN json_extract(a.diff,'$.status.to')='ready' THEN a.at END) ready,
      MIN(CASE WHEN json_extract(a.diff,'$.status.to')='completed' THEN a.at END) collected
      FROM orders o LEFT JOIN audit a ON a.entity_type='order' AND a.entity_id=o.id AND a.action='order.status'
      WHERE ${where} GROUP BY o.id)
      SELECT AVG(CASE WHEN ready>=accepted THEN (julianday(ready)-julianday(accepted))*1440 END) prep,
      AVG(CASE WHEN accepted>=started THEN (julianday(accepted)-julianday(started))*1440 END) acceptance,
      AVG(CASE WHEN collected>=ready THEN (julianday(collected)-julianday(ready))*1440 END) collection,
      SUM(ready>=accepted) timed FROM times`,args},
  ];
  const [stats,liveRows,seriesRows,branchRows,timing]=await db.batch(requests,'read');
  const counts={received:0,preparing:0,ready:0,active:0,unprinted:0};
  for(const row of liveRows.rows)for(const key of Object.keys(counts) as (keyof typeof counts)[])counts[key]+=n(row,key);
  const keys=range.hourly?Array.from({length:24},(_,i)=>String(i).padStart(2,'0')):
    Array.from({length:Math.round((Date.parse(range.end)-Date.parse(range.start))/DAY)},(_,i)=>qatarDate(new Date(Date.parse(range.start)+i*DAY)));
  const report=await cachedSalesReport({scope,branch:query.branch,period:dashboardSalesPeriod(query,now)},now);
  const series=keys.map(key=>{const row=seriesRows.rows.find(r=>r.bucket===key);const sales=range.hourly?(report.hours??[]).find(item=>item.key===key)?.salesMinor??0:report.days.find(day=>day.date===key)?.netSalesMinor??0;return {key,orders:n(row,'orders'),salesMinor:sales};});
  const branches=liveRows.rows.map(row=>({id:String(row.branch_id) as BranchId,received:n(row,'received'),preparing:n(row,'preparing'),ready:n(row,'ready'),active:n(row,'active'),unprinted:n(row,'unprinted'),orders:0,salesMinor:0}));
  for(const row of branchRows.rows){let b=branches.find(b=>b.id===row.branch_id);if(!b){b={id:String(row.branch_id) as BranchId,received:0,preparing:0,ready:0,active:0,unprinted:0,orders:0,salesMinor:0};branches.push(b);}b.orders=n(row,'orders');}
  for(const row of report.branches){let b=branches.find(b=>b.id===row.branchId);if(!b){b={id:row.branchId,received:0,preparing:0,ready:0,active:0,unprinted:0,orders:0,salesMinor:0};branches.push(b);}b.salesMinor=row.netSalesMinor;}
  const oldest=(key:string)=>liveRows.rows.map(r=>r[key]).filter((v):v is string=>typeof v==='string').sort()[0]??null;
  return {generatedAt:now.toISOString(),range:{from:range.from,to:range.to},counts,series,hourly:range.hourly,branches,
    metrics:{orders:n(stats.rows[0],'orders'),completed:n(stats.rows[0],'completed'),cancelled:n(stats.rows[0],'cancelled'),paidSalesMinor:report.totals.netSalesMinor,unpaidMinor:n(stats.rows[0],'unpaid'),averageMinor:report.totals.averagePerSaleMinor,prepMinutes:minutes(timing.rows[0],'prep'),acceptMinutes:minutes(timing.rows[0],'acceptance'),collectionMinutes:minutes(timing.rows[0],'collection'),timedOrders:n(timing.rows[0],'timed')},
    dailySales:report.days,salesPayments:report.totals.payments,salesConvention:report.period.convention,
    popular:report.topItems.filter(item=>item.dishId!=='legacy-order-adjustments').slice(0,5).map(item=>({dishId:item.dishId,name:item.name,nameAr:item.nameAr,quantity:item.quantity})),
    salesChannels:report.channels.filter(row=>row.salesCount>0).map(row=>({key:row.key,label:row.label,labelAr:row.labelAr,salesCount:row.salesCount,netSalesMinor:row.netSalesMinor,shareBps:row.shareBps})),
    attention:[{kind:'received',count:counts.received,oldestAt:oldest('oldest_received')},{kind:'ready',count:counts.ready,oldestAt:oldest('oldest_ready')},{kind:'unprinted',count:counts.unprinted,oldestAt:null}]};
}
