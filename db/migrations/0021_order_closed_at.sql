ALTER TABLE orders ADD COLUMN closed_at TEXT;
CREATE INDEX IF NOT EXISTS orders_closed_phone ON orders(closed_at) WHERE customer_phone IS NOT NULL;
-- Backfill for migrate(). Production also runs the same rules in ensureOrderColumns (exact ms math via inferClosedAt).
-- Historical purge_after used a hard-coded 90d — reverse with 90, never ORDER_RETENTION_DAYS.
UPDATE orders SET closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', julianday(purge_after) - 90)
  WHERE closed_at IS NULL AND purge_after IS NOT NULL;
UPDATE orders SET closed_at = voided_at
  WHERE closed_at IS NULL AND voided_at IS NOT NULL;
UPDATE orders SET closed_at = updated_at
  WHERE closed_at IS NULL AND status IN ('completed','cancelled','refunded');
