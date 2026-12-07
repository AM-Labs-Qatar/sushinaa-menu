-- XXYYABC repeats on the same day next month, so the guest number cannot stay unique forever.
DROP INDEX IF EXISTS orders_branch_number; -- allow-drop-index rebuild non-unique
CREATE INDEX IF NOT EXISTS orders_branch_number ON orders(branch_id, order_number);
