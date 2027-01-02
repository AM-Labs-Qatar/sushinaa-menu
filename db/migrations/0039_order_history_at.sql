-- Store the history timestamp that STATUS_AT_SQL used to compute on every read:
-- last order.status audit time, else paid_at, else created_at.
ALTER TABLE orders ADD COLUMN history_at TEXT;

UPDATE orders SET history_at = COALESCE(
  (SELECT MAX(at) FROM audit WHERE entity_type = 'order' AND entity_id = orders.id AND action = 'order.status'),
  paid_at,
  created_at
);

CREATE TRIGGER IF NOT EXISTS orders_history_at_insert
AFTER INSERT ON orders
BEGIN
  UPDATE orders SET history_at = COALESCE(NEW.paid_at, NEW.created_at) WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS orders_history_at_update
AFTER UPDATE OF paid_at, created_at ON orders
BEGIN
  UPDATE orders SET history_at = COALESCE(
    (SELECT MAX(at) FROM audit WHERE entity_type = 'order' AND entity_id = NEW.id AND action = 'order.status'),
    NEW.paid_at,
    NEW.created_at
  ) WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS audit_history_at_insert
AFTER INSERT ON audit
WHEN NEW.entity_type = 'order' AND NEW.action = 'order.status' AND NEW.entity_id IS NOT NULL
BEGIN
  UPDATE orders SET history_at = COALESCE(
    (SELECT MAX(at) FROM audit WHERE entity_type = 'order' AND entity_id = NEW.entity_id AND action = 'order.status'),
    paid_at,
    created_at
  ) WHERE id = NEW.entity_id;
END;

CREATE INDEX IF NOT EXISTS orders_branch_history_at ON orders(branch_id, history_at, order_number, id);
CREATE INDEX IF NOT EXISTS orders_history_at ON orders(history_at, order_number, id);
CREATE INDEX IF NOT EXISTS orders_branch_voided_at_all ON orders(branch_id, voided_at);
