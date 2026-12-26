-- LOCAL/DEV migration: denomination counts, cash movements, and shift-close settings.
-- Never apply against live Turso sushinaa-cms from this agent without an explicit cutover.
ALTER TABLE cashier_shifts ADD COLUMN opening_float_denominations_json TEXT;
ALTER TABLE cashier_shifts ADD COLUMN counted_denominations_json TEXT;

CREATE TABLE IF NOT EXISTS shift_cash_movements (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES cashier_shifts(id),
  branch_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pay_in','pay_out','safe_drop')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT,
  voided_by TEXT
);
CREATE INDEX IF NOT EXISTS shift_cash_movements_shift_created ON shift_cash_movements(shift_id, created_at);

CREATE TABLE IF NOT EXISTS pos_shift_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  variance_alert_minor INTEGER NOT NULL DEFAULT 2000 CHECK (variance_alert_minor >= 0),
  owner_emails_json TEXT NOT NULL DEFAULT '[]'
);
INSERT OR IGNORE INTO pos_shift_settings (id, variance_alert_minor, owner_emails_json) VALUES (1, 2000, '[]');

ALTER TABLE business_day_closes ADD COLUMN email_status TEXT;
ALTER TABLE business_day_closes ADD COLUMN email_detail TEXT;
