import { db } from '@/cms/db';
import { initOrders } from './checkout/repository';
import { applyEdits, linesFromSnapshot, type ResolvedEdit } from './edits';
import type { OrderQuery } from './contracts';
import type { BranchScope } from './scope';
import { buildOrderListFilter, historyKeysetSql } from './order-list-filter';
import { formatOrderExportRow, orderExportHeaderRow } from './order-export';

const CHUNK = 100;

type Cursor = { sortAt: string; orderNumber: number; id: string };

async function loadChunk(
  scope: BranchScope,
  query: OrderQuery,
  actorUsername: string | undefined,
  cursor: Cursor | null,
) {
  const filter = buildOrderListFilter(scope, query, actorUsername);
  const where = [...filter.where];
  const args: (string | number)[] = [...filter.args];
  if (cursor) {
    where.push(historyKeysetSql(filter.orderBy));
    args.push(cursor.sortAt, cursor.sortAt, cursor.orderNumber, cursor.sortAt, cursor.orderNumber, cursor.id);
  }
  const rows = (await db.execute({
    sql: `SELECT id, branch_id, status, created_at, total_minor, paid_at, payment_method, order_number, snapshot,
            ${filter.orderBy} AS sort_at
          FROM orders WHERE ${where.join(' AND ')}
          ORDER BY ${filter.orderBy} DESC, order_number DESC, id DESC
          LIMIT ?`,
    args: [...args, CHUNK],
  })).rows;
  const edits = new Map<string, ResolvedEdit[]>();
  if (rows.length) {
    const editRows = (await db.execute({
      sql: `SELECT order_id, payload FROM order_edits WHERE order_id IN (${rows.map(() => '?').join(',')}) ORDER BY created_at, id`,
      args: rows.map((row) => String(row.id)),
    })).rows;
    for (const row of editRows) {
      const id = String(row.order_id);
      edits.set(id, [...(edits.get(id) ?? []), JSON.parse(String(row.payload)) as ResolvedEdit]);
    }
  }
  return rows.map((row) => {
    const snapshot = JSON.parse(String(row.snapshot));
    const lines = applyEdits(linesFromSnapshot(snapshot.lines ?? []), edits.get(String(row.id)) ?? []).lines.filter((line) => !line.voided);
    return {
      id: String(row.id),
      sortAt: String(row.sort_at ?? row.created_at),
      orderNumber: row.order_number == null ? 0 : Number(row.order_number),
      csv: formatOrderExportRow({
        orderNumber: row.order_number == null ? null : Number(row.order_number),
        branchId: String(row.branch_id),
        status: String(row.status),
        createdAt: String(row.created_at),
        totalMinor: Number(row.total_minor),
        paidAt: row.paid_at == null ? null : String(row.paid_at),
        paymentMethod: String(row.payment_method),
        lines,
      }),
    };
  });
}

export async function* iterateOrderExportCsv(
  scope: BranchScope,
  query: OrderQuery,
  actorUsername?: string,
): AsyncGenerator<string> {
  await initOrders();
  yield `\uFEFF${orderExportHeaderRow()}`;
  let cursor: Cursor | null = null;
  for (;;) {
    const rows = await loadChunk(scope, query, actorUsername, cursor);
    if (!rows.length) return;
    for (const row of rows) yield `\r\n${row.csv}`;
    const last = rows[rows.length - 1]!;
    cursor = { sortAt: last.sortAt, orderNumber: last.orderNumber, id: last.id };
    if (rows.length < CHUNK) return;
  }
}

export async function collectOrderExportCsv(
  scope: BranchScope,
  query: OrderQuery,
  actorUsername?: string,
): Promise<string> {
  let csv = '';
  for await (const chunk of iterateOrderExportCsv(scope, query, actorUsername)) csv += chunk;
  return csv;
}
