-- Additive indexes for sales reports filtered by paid_at, voids and refunds.
-- Filter with plain column ranges so SQLite can use these indexes.
-- Void indexes are partial so kitchen polls that require voided_at IS NULL
-- keep using the existing kitchen indexes.
CREATE INDEX IF NOT EXISTS orders_branch_paid_at ON orders(branch_id, paid_at);
CREATE INDEX IF NOT EXISTS orders_paid_at ON orders(paid_at);
CREATE INDEX IF NOT EXISTS orders_branch_voided_at ON orders(branch_id, voided_at) WHERE voided_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_voided_at ON orders(voided_at) WHERE voided_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_branch_refunded_at ON orders(branch_id, refunded_at);
CREATE INDEX IF NOT EXISTS orders_refunded_at ON orders(refunded_at);
CREATE INDEX IF NOT EXISTS orders_branch_created_unpaid ON orders(branch_id, created_at) WHERE paid_at IS NULL;
CREATE INDEX IF NOT EXISTS payment_events_kind_recorded ON payment_events(kind, recorded_at);
CREATE INDEX IF NOT EXISTS order_adjustments_settled_at ON order_adjustments(settled_at);
CREATE INDEX IF NOT EXISTS order_edits_order_created ON order_edits(order_id, created_at, id);
