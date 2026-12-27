import type { DbRow, SqlStatement } from "@/cms/sql";
import { db } from "@/cms/db";
import { readMenu } from "@/cms/repository";
import { initOrders } from "./checkout/repository";
import { branchClause, type BranchScope } from "./scope";
import { CMS_KITCHEN, NOT_CANCELLED, NOT_VOIDED } from "./visibility";
import type { BranchId } from "@/branches/branches";
import { BRANCHES } from "@/branches/branches";
import type {
  BranchComparisonData,
  BranchComparisonRow,
  ExpandView,
  LedgerExpandData,
  MenuPerformanceData,
  MenuPerformanceRow,
  OperationsExpandData,
  OperationsQuery,
  ServiceExpandData,
  SlowOrderRow,
} from "./operations-contracts";
import {
  operationRange,
  operationScope,
  qatarDate,
} from "./operations-calendar";
import type { TenderLine } from "./counter-tender";
import {
  ledgerCsv,
  sharePercent,
  sortMenuPerformance,
  splitPaidTenders,
} from "./operations-expand-helpers";

export {
  filterMenuPerformance,
  ledgerCsv,
  sharePercent,
  sortMenuPerformance,
  splitPaidTenders,
} from "./operations-expand-helpers";

const DAY = 86400000;
const n = (row: DbRow | undefined, key: string) => Number(row?.[key] ?? 0);
const minutes = (row: DbRow | undefined, key: string) =>
  row?.[key] == null ? null : Math.round(Number(row[key]) * 10) / 10;
const valid = NOT_CANCELLED;
const paid = `paid_at IS NOT NULL AND ${valid}`;

const LINE_SALES_SQL = `WITH chosen AS (SELECT id, snapshot FROM orders WHERE PLACEHOLDER_WHERE AND ${valid}),
  lines AS (SELECT o.id order_id, 'L' || j.key line_id, json_extract(j.value, '$.dishId') dish_id,
    json_extract(j.value, '$.name') name, json_extract(j.value, '$.nameAr') name_ar,
    json_extract(j.value, '$.quantity') quantity,
    COALESCE(json_extract(j.value, '$.unitMinor'),
      CASE WHEN json_extract(j.value, '$.quantity') > 0
        THEN json_extract(j.value, '$.totalMinor') / json_extract(j.value, '$.quantity')
        ELSE json_extract(j.value, '$.totalMinor') END) unit_minor
    FROM chosen o, json_each(o.snapshot, '$.lines') j
    UNION ALL SELECT e.order_id, json_extract(e.payload, '$.line.id'), json_extract(e.payload, '$.line.dishId'),
      json_extract(e.payload, '$.line.name'), json_extract(e.payload, '$.line.nameAr'),
      json_extract(e.payload, '$.line.quantity'), json_extract(e.payload, '$.line.unitMinor')
    FROM order_edits e JOIN chosen o ON o.id = e.order_id WHERE e.kind = 'add_item'),
  current_lines AS (SELECT l.*, COALESCE((SELECT json_extract(e.payload, '$.quantity') FROM order_edits e
    WHERE e.order_id = l.order_id AND e.line_id = l.line_id AND e.kind = 'qty' ORDER BY e.created_at DESC, e.id DESC LIMIT 1), l.quantity) qty
    FROM lines l WHERE NOT EXISTS (SELECT 1 FROM order_edits e WHERE e.order_id = l.order_id AND e.line_id = l.line_id AND e.kind = 'void'))
  SELECT dish_id, MAX(name) name, MAX(name_ar) name_ar, SUM(qty) quantity, SUM(qty * COALESCE(unit_minor, 0)) revenue
  FROM current_lines WHERE dish_id IS NOT NULL GROUP BY dish_id`;

const TIMES_SQL = `SELECT o.id, o.order_number, o.branch_id, COALESCE(o.order_surface, 'pickup') surface,
  COALESCE(o.paid_at, o.created_at) started,
  MIN(CASE WHEN json_extract(a.diff, '$.status.to') IN ('accepted', 'preparing') THEN a.at END) accepted,
  MIN(CASE WHEN json_extract(a.diff, '$.status.to') = 'ready' THEN a.at END) ready,
  MIN(CASE WHEN json_extract(a.diff, '$.status.to') = 'completed' THEN a.at END) collected
  FROM orders o LEFT JOIN audit a ON a.entity_type = 'order' AND a.entity_id = o.id AND a.action = 'order.status'
  WHERE PLACEHOLDER_WHERE GROUP BY o.id`;

function scopeSql(scope: BranchScope, query: OperationsQuery, now: Date) {
  const selected = operationScope(scope, query.branch);
  const branch = branchClause(selected);
  const range = operationRange(query, now);
  const live = `${CMS_KITCHEN} AND ${branch.sql} AND ${NOT_VOIDED}`;
  const where = `${live} AND created_at >= ? AND created_at < ?`;
  const ranged = `${CMS_KITCHEN} AND ${branch.sql} AND created_at >= ? AND created_at < ?`;
  const args = [...branch.args, range.start, range.end];
  return { selected, branch, range, live, where, ranged, args };
}

function bucketKeys(range: { hourly: boolean; start: string; end: string }) {
  return range.hourly
    ? Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"))
    : Array.from(
        {
          length: Math.round(
            (Date.parse(range.end) - Date.parse(range.start)) / DAY,
          ),
        },
        (_, i) => qatarDate(new Date(Date.parse(range.start) + i * DAY)),
      );
}

function configuredIds(scope: BranchScope): BranchId[] {
  if (scope.kind === "branch") return [scope.branchId];
  if (scope.kind === "none") return [];
  return BRANCHES.map((branch) => branch.slug);
}

async function menuPerformance(
  scope: BranchScope,
  query: OperationsQuery,
  now: Date,
): Promise<MenuPerformanceData> {
  const { range, where, args } = scopeSql(scope, query, now);
  const [{ menu }, sales] = await Promise.all([
    readMenu(),
    db.execute({
      sql: LINE_SALES_SQL.replace("PLACEHOLDER_WHERE", where),
      args,
    }),
  ]);
  const sold = new Map(sales.rows.map((row) => [String(row.dish_id), row]));
  const categories = [...menu.categories]
    .sort((a, b) => a.order - b.order)
    .map((category) => ({
      id: category.id,
      name: category.name,
      nameAr: category.nameAr ?? category.name,
    }));
  const categoryById = new Map(
    categories.map((category) => [category.id, category]),
  );
  const rows: MenuPerformanceRow[] = menu.dishes.map((dish) => {
    const hit = sold.get(dish.id);
    const category = categoryById.get(dish.section);
    return {
      dishId: dish.id,
      name: dish.name,
      nameAr: dish.nameAr || dish.name,
      categoryId: dish.section,
      categoryName: category?.name ?? dish.section,
      categoryNameAr: category?.nameAr ?? dish.section,
      quantity: n(hit, "quantity"),
      revenueMinor: Math.round(n(hit, "revenue")),
      sharePct: 0,
    };
  });
  for (const [dishId, hit] of sold) {
    if (rows.some((row) => row.dishId === dishId)) continue;
    rows.push({
      dishId,
      name: String(hit.name ?? dishId),
      nameAr: String(hit.name_ar ?? hit.name ?? dishId),
      categoryId: "",
      categoryName: "",
      categoryNameAr: "",
      quantity: n(hit, "quantity"),
      revenueMinor: Math.round(n(hit, "revenue")),
      sharePct: 0,
    });
  }
  const revenueMinor = rows.reduce((sum, row) => sum + row.revenueMinor, 0);
  const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  for (const row of rows)
    row.sharePct = sharePercent(row.revenueMinor, revenueMinor);
  return {
    view: "menu",
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to },
    categories,
    rows: sortMenuPerformance(rows, "quantity"),
    totals: { quantity, revenueMinor },
  };
}

async function branchComparison(
  scope: BranchScope,
  query: OperationsQuery,
  now: Date,
): Promise<BranchComparisonData> {
  const { selected, branch, range, where, ranged, args } = scopeSql(
    scope,
    query,
    now,
  );
  const requests: SqlStatement[] = [
    {
      sql: `SELECT branch_id, COUNT(*) orders,
      SUM(CASE WHEN ${paid} THEN 1 ELSE 0 END) paid_orders,
      SUM(CASE WHEN ${paid} THEN total_minor ELSE 0 END) sales,
      SUM(CASE WHEN COALESCE(order_surface, 'pickup') = 'pickup' THEN 1 ELSE 0 END) online_orders,
      SUM(CASE WHEN order_surface = 'staff' THEN 1 ELSE 0 END) staff_orders
      FROM orders WHERE ${where} GROUP BY branch_id`,
      args,
    },
    {
      sql: `SELECT branch_id, COUNT(*) cancelled_voided FROM orders
      WHERE ${ranged} AND (voided_at IS NOT NULL OR status IN ('cancelled', 'refunded'))
      GROUP BY branch_id`,
      args,
    },
    {
      sql: `SELECT id, branch_id, payment_method, paid_at, total_minor FROM orders WHERE ${where} AND ${paid}`,
      args,
    },
    {
      sql: `SELECT t.order_id, t.kind, t.amount_minor FROM order_tenders t
      JOIN orders o ON o.id = t.order_id
      WHERE ((COALESCE(o.order_surface, 'pickup') = 'pickup' AND (o.payment_method = 'pay_at_pickup' OR o.paid_at IS NOT NULL)) OR o.order_surface = 'staff')
        AND ${branch.sql.replaceAll("branch_id", "o.branch_id")} AND o.voided_at IS NULL
        AND o.created_at >= ? AND o.created_at < ?
        AND o.paid_at IS NOT NULL AND o.status NOT IN ('cancelled', 'refunded')`,
      args,
    },
    {
      sql: `WITH times AS (${TIMES_SQL.replace("PLACEHOLDER_WHERE", where)})
      SELECT branch_id, AVG(CASE WHEN ready >= accepted THEN (julianday(ready) - julianday(accepted)) * 1440 END) prep
      FROM times GROUP BY branch_id`,
      args,
    },
  ];
  const [sales, cancelled, paidOrders, tenders, timing] = await db.batch(
    requests,
    "read",
  );
  const tendersByOrder = new Map<string, TenderLine[]>();
  for (const row of tenders.rows) {
    const id = String(row.order_id);
    const list = tendersByOrder.get(id) ?? [];
    const kind = String(row.kind);
    if (kind === "cash" || kind === "card")
      list.push({ kind, amountMinor: n(row, "amount_minor") });
    tendersByOrder.set(id, list);
  }
  const cashByBranch = new Map<string, number>();
  const cardByBranch = new Map<string, number>();
  for (const row of paidOrders.rows) {
    const split = splitPaidTenders(
      String(row.payment_method),
      row.paid_at == null ? null : String(row.paid_at),
      n(row, "total_minor"),
      tendersByOrder.get(String(row.id)) ?? [],
    );
    const branchId = String(row.branch_id);
    cashByBranch.set(
      branchId,
      (cashByBranch.get(branchId) ?? 0) + split.cashMinor,
    );
    cardByBranch.set(
      branchId,
      (cardByBranch.get(branchId) ?? 0) + split.cardSadadMinor,
    );
  }
  const ids = configuredIds(selected);
  const rows: BranchComparisonRow[] = ids.map((id) => {
    const sale = sales.rows.find((row) => row.branch_id === id);
    const paidSalesMinor = n(sale, "sales");
    const paidCount = n(sale, "paid_orders");
    return {
      id,
      paidSalesMinor,
      orders: n(sale, "orders"),
      paidOrders: paidCount,
      averageMinor: paidCount ? Math.round(paidSalesMinor / paidCount) : 0,
      onlineOrders: n(sale, "online_orders"),
      staffOrders: n(sale, "staff_orders"),
      cashMinor: cashByBranch.get(id) ?? 0,
      cardSadadMinor: cardByBranch.get(id) ?? 0,
      cancelledVoided: n(
        cancelled.rows.find((row) => row.branch_id === id),
        "cancelled_voided",
      ),
      avgPrepMinutes: minutes(
        timing.rows.find((row) => row.branch_id === id),
        "prep",
      ),
    };
  });
  return {
    view: "branches",
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to },
    rows,
  };
}

async function serviceExpand(
  scope: BranchScope,
  query: OperationsQuery,
  now: Date,
): Promise<ServiceExpandData> {
  const { selected, range, where, args } = scopeSql(scope, query, now);
  const hourSql = `strftime('%H', datetime(created_at, '+3 hours'))`;
  const requests: SqlStatement[] = [
    {
      sql: `WITH times AS (${TIMES_SQL.replace("PLACEHOLDER_WHERE", where)})
      SELECT branch_id,
        AVG(CASE WHEN accepted >= started THEN (julianday(accepted) - julianday(started)) * 1440 END) acceptance,
        AVG(CASE WHEN ready >= accepted THEN (julianday(ready) - julianday(accepted)) * 1440 END) prep,
        AVG(CASE WHEN collected >= ready THEN (julianday(collected) - julianday(ready)) * 1440 END) collection,
        SUM(ready >= accepted) timed
      FROM times GROUP BY branch_id`,
      args,
    },
    {
      sql: `SELECT ${hourSql} hour, branch_id, COUNT(*) orders FROM orders WHERE ${where} GROUP BY hour, branch_id`,
      args,
    },
    {
      sql: `SELECT ${hourSql} hour, COUNT(*) orders, SUM(CASE WHEN ${paid} THEN total_minor ELSE 0 END) sales
      FROM orders WHERE ${where} GROUP BY hour ORDER BY hour`,
      args,
    },
    {
      sql: `WITH times AS (${TIMES_SQL.replace("PLACEHOLDER_WHERE", where)})
      SELECT id, order_number, branch_id, surface,
        CASE WHEN accepted >= started THEN (julianday(accepted) - julianday(started)) * 1440 END accept_min,
        CASE WHEN ready >= accepted THEN (julianday(ready) - julianday(accepted)) * 1440 END prep_min,
        CASE WHEN collected >= ready THEN (julianday(collected) - julianday(ready)) * 1440 END collection_min
      FROM times
      WHERE accepted IS NOT NULL OR ready IS NOT NULL OR collected IS NOT NULL`,
      args,
    },
  ];
  const [timing, hourBranch, hours, slow] = await db.batch(requests, "read");
  const busiest = new Map<string, { hour: string; orders: number }>();
  for (const row of hourBranch.rows) {
    const id = String(row.branch_id);
    const orders = n(row, "orders");
    const current = busiest.get(id);
    if (
      !current ||
      orders > current.orders ||
      (orders === current.orders && String(row.hour) < current.hour)
    ) {
      busiest.set(id, { hour: String(row.hour), orders });
    }
  }
  const branches = configuredIds(selected).map((id) => {
    const row = timing.rows.find((item) => item.branch_id === id);
    const peak = busiest.get(id);
    return {
      id,
      acceptMinutes: minutes(row, "acceptance"),
      prepMinutes: minutes(row, "prep"),
      collectionMinutes: minutes(row, "collection"),
      timedOrders: n(row, "timed"),
      busiestHour: peak?.hour ?? null,
      busiestHourOrders: peak?.orders ?? 0,
    };
  });
  const hourRows = Array.from({ length: 24 }, (_, i) => {
    const hour = String(i).padStart(2, "0");
    const row = hours.rows.find((item) => item.hour === hour);
    return { hour, orders: n(row, "orders"), salesMinor: n(row, "sales") };
  });
  const slowest: SlowOrderRow[] = slow.rows
    .map((row) => {
      const acceptMinutes = minutes(row, "accept_min");
      const prepMinutes = minutes(row, "prep_min");
      const collectionMinutes = minutes(row, "collection_min");
      const totalMinutes =
        Math.round(
          ((acceptMinutes ?? 0) +
            (prepMinutes ?? 0) +
            (collectionMinutes ?? 0)) *
            10,
        ) / 10;
      return {
        orderId: String(row.id),
        orderNumber: row.order_number == null ? null : Number(row.order_number),
        branchId: String(row.branch_id) as BranchId,
        channel:
          String(row.surface) === "staff"
            ? ("staff" as const)
            : ("online" as const),
        acceptMinutes,
        prepMinutes,
        collectionMinutes,
        totalMinutes,
      };
    })
    .filter((row) => row.totalMinutes > 0)
    .sort(
      (a, b) =>
        b.totalMinutes - a.totalMinutes ||
        String(a.orderNumber).localeCompare(String(b.orderNumber)),
    )
    .slice(0, 15);
  return {
    view: "service",
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to },
    branches,
    hours: hourRows,
    slowest,
  };
}

async function ledgerExpand(
  scope: BranchScope,
  query: OperationsQuery,
  now: Date,
): Promise<LedgerExpandData> {
  const { range, ranged, args } = scopeSql(scope, query, now);
  const bucket = range.hourly
    ? `strftime('%H', datetime(created_at, '+3 hours'))`
    : `strftime('%Y-%m-%d', datetime(created_at, '+3 hours'))`;
  const coupon = `COALESCE(CAST(json_extract(snapshot, '$.coupon.discountMinor') AS INTEGER), 0)`;
  const result = await db.execute({
    sql: `SELECT ${bucket} bucket,
      SUM(CASE WHEN ${NOT_VOIDED} THEN 1 ELSE 0 END) orders,
      SUM(CASE WHEN ${paid} AND ${NOT_VOIDED} THEN total_minor + ${coupon} ELSE 0 END) gross,
      SUM(CASE WHEN ${paid} AND ${NOT_VOIDED} THEN ${coupon} ELSE 0 END) coupons,
      SUM(CASE WHEN paid_at IS NOT NULL AND (voided_at IS NOT NULL OR status IN ('cancelled', 'refunded')) THEN total_minor ELSE 0 END) voids,
      SUM(CASE WHEN ${paid} AND ${NOT_VOIDED} THEN total_minor ELSE 0 END) net
      FROM orders WHERE ${ranged} GROUP BY bucket ORDER BY bucket`,
    args,
  });
  const rows = bucketKeys(range).map((key) => {
    const row = result.rows.find((item) => item.bucket === key);
    return {
      key,
      orders: n(row, "orders"),
      grossSalesMinor: n(row, "gross"),
      couponDiscountsMinor: n(row, "coupons"),
      voidsRefundsMinor: n(row, "voids"),
      netSalesMinor: n(row, "net"),
    };
  });
  return {
    view: "ledger",
    generatedAt: now.toISOString(),
    range: { from: range.from, to: range.to },
    hourly: range.hourly,
    rows,
  };
}

export async function operationsExpand(
  scope: BranchScope,
  query: OperationsQuery,
  view: ExpandView,
  now = new Date(),
): Promise<OperationsExpandData> {
  await initOrders();
  if (view === "menu") return menuPerformance(scope, query, now);
  if (view === "branches") return branchComparison(scope, query, now);
  if (view === "service") return serviceExpand(scope, query, now);
  return ledgerExpand(scope, query, now);
}

export async function operationsLedgerCsv(
  scope: BranchScope,
  query: OperationsQuery,
  now = new Date(),
) {
  const data = await ledgerExpand(scope, query, now);
  return { csv: ledgerCsv(data.rows, data.hourly), range: data.range };
}
