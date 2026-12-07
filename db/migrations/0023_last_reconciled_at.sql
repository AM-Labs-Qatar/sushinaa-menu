-- Fair Sadad reconcile candidate selection (NULLS FIRST backoff).
ALTER TABLE orders ADD COLUMN last_reconciled_at TEXT;
