CREATE INDEX IF NOT EXISTS audit_order_status ON audit(entity_type, entity_id, action, at);
