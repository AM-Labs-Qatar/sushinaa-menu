// Keep identical to db/migrations/0002_orders.sql. Bootstrap is guarded in initDb.
export const ORDER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'placed',
  payment_method TEXT NOT NULL DEFAULT 'mock',
  paid_at TEXT,
  session_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  total_minor INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'QAR',
  customer_name TEXT, customer_phone TEXT, car_plate TEXT,
  car_colour TEXT, car_model TEXT, instructions TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, purge_after TEXT,
  UNIQUE(session_hash, idempotency_key)
)`,
  // purge_after is unused; do not drop (check-migrations bans DROP). Retention uses closed_at.
  `CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS payment_attempts (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), provider TEXT NOT NULL, reference TEXT UNIQUE, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS order_events (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), provider_event TEXT UNIQUE, type TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS order_outbox (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), event TEXT NOT NULL, created_at TEXT NOT NULL, delivered_at TEXT, UNIQUE(order_id,event))`
];

export const ORDER_NUMBER_SQL = [
  `ALTER TABLE orders ADD COLUMN order_number INTEGER`,
  `CREATE UNIQUE INDEX IF NOT EXISTS orders_branch_number ON orders(branch_id, order_number)`,
];

export const STAFF_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS staff_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  branch_id TEXT,
  auth_version INTEGER NOT NULL DEFAULT 1,
  disabled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  auth_version INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  created_at TEXT NOT NULL
)`,
];

export const EDIT_SQL = [
  `ALTER TABLE orders ADD COLUMN amended_at TEXT`,
  `CREATE TABLE IF NOT EXISTS order_edits (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL,
  line_id TEXT,
  payload JSON NOT NULL,
  reason_code TEXT NOT NULL,
  note TEXT,
  actor TEXT,
  before_total_minor INTEGER NOT NULL,
  after_total_minor INTEGER NOT NULL,
  created_at TEXT NOT NULL
)`,
  `CREATE TRIGGER IF NOT EXISTS order_edits_append_only_update BEFORE UPDATE ON order_edits BEGIN SELECT RAISE(ABORT, 'order_edits is append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS order_edits_append_only_delete BEFORE DELETE ON order_edits BEGIN SELECT RAISE(ABORT, 'order_edits is append-only'); END`,
  `CREATE TABLE IF NOT EXISTS order_adjustments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  edit_id TEXT NOT NULL REFERENCES order_edits(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  created_at TEXT NOT NULL,
  settled_at TEXT
)`,
];

export const PRINT_SQL = [
  `ALTER TABLE orders ADD COLUMN printed_at TEXT`,
  `ALTER TABLE orders ADD COLUMN print_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN print_claim_id TEXT`,
  `ALTER TABLE orders ADD COLUMN print_claimed_at TEXT`,
  `CREATE INDEX IF NOT EXISTS orders_branch_printed ON orders(branch_id, printed_at)`,
];

/** Keep identical to db/migrations/0008_customer_arrived.sql. */
export const ARRIVED_SQL = [
  `ALTER TABLE orders ADD COLUMN customer_arrived_at TEXT`,
];


/** Keep identical to db/migrations/0010_oxipos.sql. */
export const OXIPOS_SQL = [
  `ALTER TABLE orders ADD COLUMN pos_export_id INTEGER`,
  `ALTER TABLE orders ADD COLUMN accepted_by_pos_at TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS orders_pos_export_id ON orders(pos_export_id)`,
  `CREATE INDEX IF NOT EXISTS orders_pos_pending ON orders(branch_id, accepted_by_pos_at)`,
];

/** Keep identical to db/migrations/0011_order_surface.sql. */
export const ORDER_SURFACE_SQL = [
  `ALTER TABLE orders ADD COLUMN order_surface TEXT NOT NULL DEFAULT 'pickup'`,
  `CREATE INDEX IF NOT EXISTS orders_surface_branch ON orders(branch_id, order_surface)`,
];

/** Keep identical to db/migrations/0012_staff_pos.sql. */
export const STAFF_POS_SQL = [
  `ALTER TABLE orders ADD COLUMN created_by TEXT`,
  `CREATE TABLE IF NOT EXISTS order_tenders (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('cash', 'card')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS order_tenders_order ON order_tenders(order_id)`,
];

/** Keep identical to db/migrations/0013_tender_card_last4.sql. */
export const TENDER_CARD_LAST4_SQL = [
  `ALTER TABLE order_tenders ADD COLUMN card_last4 TEXT CHECK (card_last4 IS NULL OR card_last4 GLOB '[0-9][0-9][0-9][0-9]')`,
];

/** Keep identical to db/migrations/0019_tender_position.sql. */
export const TENDER_POSITION_SQL = [
  `ALTER TABLE order_tenders ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
];

/** Keep identical to db/migrations/0014_order_void.sql. */
export const ORDER_VOID_SQL = [
  `ALTER TABLE orders ADD COLUMN voided_at TEXT`,
  `ALTER TABLE orders ADD COLUMN void_reason TEXT`,
  `ALTER TABLE orders ADD COLUMN void_note TEXT`,
];

/** Keep identical to db/migrations/0021_order_closed_at.sql (ALTER + index only). */
export const CLOSED_AT_SQL = [
  `ALTER TABLE orders ADD COLUMN closed_at TEXT`,
  `CREATE INDEX IF NOT EXISTS orders_closed_phone ON orders(closed_at) WHERE customer_phone IS NOT NULL`,
];

/** Keep identical to db/migrations/0015_supervisor_pin.sql. */
export const SUPERVISOR_PIN_SQL = [
  `CREATE TABLE IF NOT EXISTS supervisor_pins (
  branch_id TEXT PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS supervisor_approvals (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  staff_username TEXT NOT NULL,
  action TEXT NOT NULL,
  order_id TEXT,
  branch_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS supervisor_approvals_token ON supervisor_approvals(token_hash)`,
];

/** Keep identical to db/migrations/0009_coupons.sql. */
export const COUPONS_SQL = [
  `CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
  value INTEGER NOT NULL CHECK ((kind = 'percent' AND value BETWEEN 1 AND 99) OR (kind = 'amount' AND value >= 1)),
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('available', 'held', 'redeemed', 'disabled')),
  held_order_id TEXT,
  held_at TEXT,
  redeemed_order_id TEXT,
  redeemed_at TEXT,
  disabled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS coupons_status_expires ON coupons(status, expires_at)`,
];

/** Keep identical to db/migrations/0007_payment_events.sql. */
export const PAYMENT_EVENTS_SQL = [
  `CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  attempt_id TEXT,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL,
  our_status TEXT NOT NULL,
  provider_reference TEXT,
  amount_minor INTEGER,
  raw_digest TEXT,
  recorded_at TEXT NOT NULL,
  event_key TEXT NOT NULL UNIQUE
)`,
  `CREATE INDEX IF NOT EXISTS payment_events_order ON payment_events(order_id, recorded_at)`,
  `CREATE INDEX IF NOT EXISTS payment_attempts_order ON payment_attempts(order_id)`,
];

/** Keep identical to db/migrations/0016_amended_print.sql. */
export const AMENDED_PRINT_SQL = [
  `ALTER TABLE orders ADD COLUMN last_printed_at TEXT`,
];

/** Keep identical to db/migrations/0017_cashier_shifts.sql. */
export const CASHIER_SHIFTS_SQL = [
  `CREATE TABLE IF NOT EXISTS cashier_shifts (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at TEXT NOT NULL,
  opened_by TEXT NOT NULL,
  opening_float_minor INTEGER NOT NULL CHECK (opening_float_minor >= 0),
  closed_at TEXT,
  closed_by TEXT,
  counted_cash_minor INTEGER CHECK (counted_cash_minor IS NULL OR counted_cash_minor >= 0),
  close_note TEXT,
  summary_json TEXT
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cashier_shifts_one_open_per_branch ON cashier_shifts(branch_id) WHERE status = 'open'`,
  `CREATE INDEX IF NOT EXISTS cashier_shifts_branch_opened ON cashier_shifts(branch_id, opened_at DESC)`,
];

/** Keep identical to db/migrations/0018_shift_business_date.sql. */
export const SHIFT_BUSINESS_DATE_SQL = [
  `ALTER TABLE cashier_shifts ADD COLUMN business_date TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cashier_shifts_one_per_branch_day ON cashier_shifts(branch_id, business_date) WHERE business_date IS NOT NULL`,
];

/** Keep identical to db/migrations/0022_payment_attention.sql. */
export const PAYMENT_ATTENTION_SQL = [
  `ALTER TABLE orders ADD COLUMN payment_attention TEXT`,
];

/** Keep identical to db/migrations/0023_last_reconciled_at.sql. */
export const LAST_RECONCILED_AT_SQL = [
  `ALTER TABLE orders ADD COLUMN last_reconciled_at TEXT`,
];
