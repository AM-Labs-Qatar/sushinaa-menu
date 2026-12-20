-- One change counter per branch ('*' covers all branches) for the live Orders board.
-- Triggers bump it on every orders write, so no write path can skip it. Idle SSE
-- watchers and order polls read this one row and skip the board queries.
CREATE TABLE IF NOT EXISTS order_activity (
  scope TEXT PRIMARY KEY,
  version INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS order_activity_insert
AFTER INSERT ON orders
BEGIN
  INSERT INTO order_activity (scope, version) VALUES ('*', 1)
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
  INSERT INTO order_activity (scope, version) SELECT NEW.branch_id, 1 WHERE NEW.branch_id IS NOT NULL
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
END;

CREATE TRIGGER IF NOT EXISTS order_activity_update
AFTER UPDATE ON orders
BEGIN
  INSERT INTO order_activity (scope, version) VALUES ('*', 1)
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
  INSERT INTO order_activity (scope, version) SELECT NEW.branch_id, 1 WHERE NEW.branch_id IS NOT NULL
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
  INSERT INTO order_activity (scope, version) SELECT OLD.branch_id, 1 WHERE OLD.branch_id IS NOT NULL AND OLD.branch_id IS NOT NEW.branch_id
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
END;

CREATE TRIGGER IF NOT EXISTS order_activity_delete
AFTER DELETE ON orders
BEGIN
  INSERT INTO order_activity (scope, version) VALUES ('*', 1)
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
  INSERT INTO order_activity (scope, version) SELECT OLD.branch_id, 1 WHERE OLD.branch_id IS NOT NULL
    ON CONFLICT(scope) DO UPDATE SET version = version + 1;
END;
