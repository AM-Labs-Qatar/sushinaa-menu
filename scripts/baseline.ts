import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";

const MIGRATION_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

const BASELINE_IDS = Array.from({ length: 23 }, (_, i) =>
  String(i + 1).padStart(4, "0"),
);

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  menu: ["id", "revision", "content"],
  sessions: ["token", "expires"],
  media: ["id", "content", "type"],
  login_attempts: ["key", "failures", "started"],
  audit: [
    "id",
    "at",
    "actor",
    "action",
    "entity_type",
    "entity_id",
    "label",
    "diff",
    "ip",
    "user_agent",
  ],
  orders: [
    "id",
    "branch_id",
    "status",
    "payment_method",
    "paid_at",
    "session_hash",
    "idempotency_key",
    "request_hash",
    "snapshot",
    "total_minor",
    "currency",
    "customer_name",
    "customer_phone",
    "car_plate",
    "car_colour",
    "car_model",
    "instructions",
    "created_at",
    "updated_at",
    "purge_after",
    "order_number",
    "printed_at",
    "print_count",
    "print_claim_id",
    "print_claimed_at",
    "amended_at",
    "customer_arrived_at",
    "pos_export_id",
    "accepted_by_pos_at",
    "order_surface",
    "created_by",
    "voided_at",
    "void_reason",
    "void_note",
    "last_printed_at",
    "closed_at",
    "payment_attention",
  ],
  payment_attempts: [
    "id",
    "order_id",
    "provider",
    "reference",
    "status",
    "created_at",
    "updated_at",
  ],
  order_events: ["id", "order_id", "provider_event", "type", "created_at"],
  order_outbox: ["id", "order_id", "event", "created_at", "delivered_at"],
  staff_users: [
    "id",
    "username",
    "password_hash",
    "role",
    "branch_id",
    "auth_version",
    "disabled_at",
    "created_at",
    "updated_at",
  ],
  staff_sessions: [
    "token_hash",
    "user_id",
    "auth_version",
    "expires",
    "created_at",
  ],
  order_edits: [
    "id",
    "order_id",
    "kind",
    "line_id",
    "payload",
    "reason_code",
    "note",
    "actor",
    "before_total_minor",
    "after_total_minor",
    "created_at",
  ],
  order_adjustments: [
    "id",
    "order_id",
    "edit_id",
    "amount_minor",
    "created_at",
    "settled_at",
  ],
  payment_events: [
    "id",
    "order_id",
    "attempt_id",
    "provider",
    "kind",
    "our_status",
    "provider_reference",
    "amount_minor",
    "raw_digest",
    "recorded_at",
    "event_key",
  ],
  coupons: [
    "id",
    "code",
    "kind",
    "value",
    "expires_at",
    "status",
    "held_order_id",
    "held_at",
    "redeemed_order_id",
    "redeemed_at",
    "disabled_at",
    "created_at",
    "updated_at",
  ],
  order_tenders: [
    "id",
    "order_id",
    "kind",
    "amount_minor",
    "created_at",
    "card_last4",
    "position",
  ],
  supervisor_pins: ["branch_id", "pin_hash", "set_by", "set_at", "updated_at"],
  supervisor_approvals: [
    "id",
    "token_hash",
    "staff_username",
    "action",
    "order_id",
    "branch_id",
    "expires_at",
    "used_at",
    "created_at",
  ],
  cashier_shifts: [
    "id",
    "branch_id",
    "status",
    "opened_at",
    "opened_by",
    "opening_float_minor",
    "closed_at",
    "closed_by",
    "counted_cash_minor",
    "close_note",
    "summary_json",
    "business_date",
  ],
};

const REQUIRED_INDEXES: Record<string, readonly string[]> = {
  orders: [
    "orders_created",
    "orders_branch_number",
    "orders_branch_printed",
    "orders_pos_export_id",
    "orders_pos_pending",
    "orders_surface_branch",
    "orders_closed_phone",
  ],
  payment_events: ["payment_events_order"],
  payment_attempts: ["payment_attempts_order"],
  coupons: ["coupons_status_expires"],
  order_tenders: ["order_tenders_order"],
  supervisor_approvals: ["supervisor_approvals_token"],
  cashier_shifts: [
    "cashier_shifts_one_open_per_branch",
    "cashier_shifts_branch_opened",
    "cashier_shifts_one_per_branch_day",
  ],
  audit: ["audit_order_status"],
};

const REQUIRED_TRIGGERS = [
  "audit_append_only_update",
  "audit_append_only_delete",
  "order_edits_append_only_update",
  "order_edits_append_only_delete",
] as const;

export class BaselineRefused extends Error {}

function resolveTargetAppEnv(
  url: string,
  rawAppEnv: string | undefined,
): "prod" | "dev" | "local" {
  const trimmed = rawAppEnv?.trim().toLowerCase() ?? "";
  if (!trimmed) {
    if (url.startsWith("file:")) return "local";
    throw new BaselineRefused("APP_ENV is required for remote baseline.");
  }
  if (trimmed !== "prod" && trimmed !== "dev" && trimmed !== "local") {
    throw new BaselineRefused("APP_ENV must be prod, dev, or local.");
  }
  if (trimmed === "local" && !url.startsWith("file:")) {
    throw new BaselineRefused("APP_ENV=local requires a file: database URL.");
  }
  return trimmed;
}

async function readMarkerEnvironment(client: Client): Promise<string | null> {
  try {
    const result = await client.execute(
      "SELECT environment FROM env_marker WHERE id = 1",
    );
    const value = result.rows[0]?.environment;
    return typeof value === "string" ? value : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(message)) return null;
    throw error;
  }
}

async function verifySchemaViaPragma(client: Client) {
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const info = await client.execute(`PRAGMA table_info(${table})`);
    if (!info.rows.length) {
      throw new BaselineRefused(`Baseline refused: missing table ${table}.`);
    }
    const present = new Set(info.rows.map((row) => String(row.name)));
    for (const column of columns) {
      if (!present.has(column)) {
        throw new BaselineRefused(
          `Baseline refused: missing column ${table}.${column}.`,
        );
      }
    }
  }

  for (const [table, indexes] of Object.entries(REQUIRED_INDEXES)) {
    const list = await client.execute(`PRAGMA index_list(${table})`);
    const present = new Set(list.rows.map((row) => String(row.name)));
    for (const index of indexes) {
      if (!present.has(index)) {
        throw new BaselineRefused(
          `Baseline refused: missing index ${table}.${index}.`,
        );
      }
    }
  }

  const triggerRows = (
    await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'trigger'",
    )
  ).rows;
  const triggers = new Set(triggerRows.map((row) => String(row.name)));
  for (const trigger of REQUIRED_TRIGGERS) {
    if (!triggers.has(trigger)) {
      throw new BaselineRefused(
        `Baseline refused: missing trigger ${trigger}.`,
      );
    }
  }
}

export async function baseline(
  url: string,
  authToken?: string,
  options: { migrationsDir?: string; appEnv?: string } = {},
) {
  const appEnv = resolveTargetAppEnv(
    url,
    options.appEnv ?? process.env.APP_ENV,
  );
  const migrationsDir =
    options.migrationsDir ?? join(process.cwd(), "db/migrations");
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const byId = new Map<string, { name: string; checksum: string }>();
  for (const name of files) {
    const id = name.slice(0, 4);
    if (!BASELINE_IDS.includes(id)) continue;
    const sql = readFileSync(join(migrationsDir, name), "utf8");
    byId.set(id, {
      name,
      checksum: createHash("sha256").update(sql).digest("hex"),
    });
  }
  for (const id of BASELINE_IDS) {
    if (!byId.has(id)) {
      throw new BaselineRefused(
        `Missing migration file for baseline id ${id}.`,
      );
    }
  }

  const client = createClient({ url, authToken });
  try {
    const marker = await readMarkerEnvironment(client);
    if (appEnv === "prod" && marker !== null && marker !== "production") {
      throw new BaselineRefused(
        "Refusing baseline: env_marker is not production for APP_ENV=prod.",
      );
    }
    if (appEnv === "dev" && marker !== null && marker !== "development") {
      throw new BaselineRefused(
        "Refusing baseline: env_marker is not development for APP_ENV=dev.",
      );
    }
    if (appEnv === "local" && marker === "production") {
      throw new BaselineRefused(
        "Refusing baseline: local cannot baseline a production marker database.",
      );
    }

    await verifySchemaViaPragma(client);

    let existing = new Map<string, string>();
    try {
      const rows = (
        await client.execute("SELECT id, checksum FROM schema_migrations")
      ).rows;
      existing = new Map(
        rows.map((row) => [String(row.id), String(row.checksum)]),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/no such table/i.test(message)) throw error;
    }

    const toInsert: Array<{ id: string; name: string; checksum: string }> = [];
    for (const id of BASELINE_IDS) {
      const entry = byId.get(id)!;
      const recorded = existing.get(id);
      if (recorded !== undefined) {
        if (recorded !== entry.checksum) {
          throw new BaselineRefused(
            `Migration ${entry.name} checksum mismatch in schema_migrations.`,
          );
        }
        continue;
      }
      toInsert.push({ id, name: entry.name, checksum: entry.checksum });
    }

    await client.execute(MIGRATION_TABLE);
    if (!toInsert.length) return 0;

    const now = new Date().toISOString();
    await client.batch(
      toInsert.map((entry) => ({
        sql: "INSERT INTO schema_migrations (id, name, checksum, applied_at) VALUES (?, ?, ?, ?)",
        args: [entry.id, entry.name, entry.checksum, now],
      })),
      "write",
    );
    return toInsert.length;
  } finally {
    client.close();
  }
}

async function main() {
  const url = process.env.CMS_DATABASE_URL || "file:./data/menu.db";
  const recorded = await baseline(url, process.env.CMS_DATABASE_AUTH_TOKEN);
  process.stdout.write(
    recorded
      ? `Baselined ${recorded} migration(s).\n`
      : "All baseline migrations already recorded.\n",
  );
}

const invoked =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (invoked) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Baseline failed."}\n`,
    );
    process.exitCode = 1;
  });
}
