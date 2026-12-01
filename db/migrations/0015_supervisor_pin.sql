CREATE TABLE IF NOT EXISTS supervisor_pins (
  branch_id TEXT PRIMARY KEY,
  pin_hash TEXT NOT NULL,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS supervisor_approvals (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  staff_username TEXT NOT NULL,
  action TEXT NOT NULL,
  order_id TEXT,
  branch_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS supervisor_approvals_token ON supervisor_approvals(token_hash);
