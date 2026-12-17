-- Unused since the Sadad reconciler was removed; nothing reads or writes it.
ALTER TABLE orders DROP COLUMN last_reconciled_at; -- allow-drop-column unused, no index, trigger or view
