-- Multi-use promo codes. Existing rows stay single-use with their status lifecycle.
-- SQLite cannot relax NOT NULL in place and migrations never rebuild tables,
-- so expires_at moves through a copy column to become nullable (NULL = no end date).
ALTER TABLE coupons ADD COLUMN expires_at_copy TEXT;
UPDATE coupons SET expires_at_copy = expires_at;
DROP INDEX IF EXISTS coupons_status_expires; -- allow-drop-index indexes expires_at, recreated below
ALTER TABLE coupons DROP COLUMN expires_at; -- allow-drop-column becomes nullable; values kept in expires_at_copy
ALTER TABLE coupons ADD COLUMN expires_at TEXT;
UPDATE coupons SET expires_at = expires_at_copy;
ALTER TABLE coupons DROP COLUMN expires_at_copy; -- allow-drop-column temporary copy, values restored above
CREATE INDEX IF NOT EXISTS coupons_status_expires ON coupons(status, expires_at);

ALTER TABLE coupons ADD COLUMN usage_mode TEXT NOT NULL DEFAULT 'single' CHECK (usage_mode IN ('single', 'multi'));
-- NULL = unlimited.
ALTER TABLE coupons ADD COLUMN max_uses INTEGER CHECK (max_uses IS NULL OR max_uses >= 1);
ALTER TABLE coupons ADD COLUMN uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0);
ALTER TABLE coupons ADD COLUMN one_per_customer INTEGER NOT NULL DEFAULT 0 CHECK (one_per_customer IN (0, 1));
ALTER TABLE coupons ADD COLUMN min_order_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_order_minor >= 0);
ALTER TABLE coupons ADD COLUMN max_discount_minor INTEGER CHECK (max_discount_minor IS NULL OR max_discount_minor >= 1);
-- JSON array of branch slugs; NULL = every branch.
ALTER TABLE coupons ADD COLUMN branch_ids_json TEXT;
ALTER TABLE coupons ADD COLUMN channels TEXT NOT NULL DEFAULT 'all' CHECK (channels IN ('all', 'online', 'pos'));
-- NULL = live from creation.
ALTER TABLE coupons ADD COLUMN starts_at TEXT;
ALTER TABLE coupons ADD COLUMN paused_at TEXT;

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id TEXT PRIMARY KEY,
  coupon_id TEXT NOT NULL REFERENCES coupons(id),
  order_id TEXT NOT NULL UNIQUE,
  customer_phone TEXT,
  discount_minor INTEGER NOT NULL CHECK (discount_minor >= 0),
  order_total_minor INTEGER NOT NULL CHECK (order_total_minor >= 0),
  state TEXT NOT NULL CHECK (state IN ('held', 'redeemed', 'released')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS coupon_redemptions_coupon_state ON coupon_redemptions(coupon_id, state);
CREATE INDEX IF NOT EXISTS coupon_redemptions_coupon_phone_state ON coupon_redemptions(coupon_id, customer_phone, state);

-- Claims count a use when they insert a held row. Every path that lets a hold go
-- (cancel, unpaid void, basket edit, hold expiry) gives the use back exactly once,
-- and a payment that lands after hold expiry takes it again.
CREATE TRIGGER IF NOT EXISTS coupon_redemption_uses
AFTER UPDATE OF state ON coupon_redemptions
WHEN (OLD.state = 'released') <> (NEW.state = 'released')
BEGIN
  UPDATE coupons
  SET uses_count = MAX(uses_count + CASE WHEN NEW.state = 'released' THEN -1 ELSE 1 END, 0),
    updated_at = NEW.updated_at
  WHERE id = NEW.coupon_id;
END;
