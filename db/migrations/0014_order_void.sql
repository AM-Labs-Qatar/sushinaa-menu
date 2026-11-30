ALTER TABLE orders ADD COLUMN voided_at TEXT;
ALTER TABLE orders ADD COLUMN void_reason TEXT;
ALTER TABLE orders ADD COLUMN void_note TEXT;
