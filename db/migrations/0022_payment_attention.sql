-- Staff flag for paid facts that arrived after cancel/expiry (manual refund).
ALTER TABLE orders ADD COLUMN payment_attention TEXT;
