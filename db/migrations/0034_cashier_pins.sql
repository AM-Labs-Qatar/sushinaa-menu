ALTER TABLE staff_users ADD COLUMN pin_hash TEXT;
ALTER TABLE staff_sessions ADD COLUMN active_cashier TEXT;
ALTER TABLE orders ADD COLUMN paid_by TEXT;
