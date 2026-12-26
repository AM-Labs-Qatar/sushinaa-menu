-- LOCAL/DEV migration: separates cashier shift close from business-day close.
-- Never apply against live Turso sushinaa-cms from this agent without an explicit cutover.
DROP INDEX IF EXISTS cashier_shifts_one_per_branch_day; -- allow-drop-index multi-shift same business day
CREATE INDEX IF NOT EXISTS cashier_shifts_branch_day ON cashier_shifts(branch_id, business_date);

CREATE TABLE IF NOT EXISTS business_day_closes (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  closed_by TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  UNIQUE (branch_id, business_date)
);
CREATE INDEX IF NOT EXISTS business_day_closes_branch_closed ON business_day_closes(branch_id, closed_at DESC);
