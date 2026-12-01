CREATE TABLE IF NOT EXISTS cashier_shifts (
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
);
CREATE UNIQUE INDEX IF NOT EXISTS cashier_shifts_one_open_per_branch ON cashier_shifts(branch_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS cashier_shifts_branch_opened ON cashier_shifts(branch_id, opened_at DESC);
