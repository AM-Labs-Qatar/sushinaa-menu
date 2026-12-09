CREATE INDEX IF NOT EXISTS orders_kitchen_live ON orders (
  branch_id,
  status,
  print_count,
  updated_at,
  amended_at,
  customer_arrived_at,
  paid_at,
  created_at
) WHERE voided_at IS NULL
  AND ((COALESCE(order_surface, 'pickup') = 'pickup' AND (payment_method='pay_at_pickup' OR paid_at IS NOT NULL)) OR (order_surface = 'staff'));

CREATE INDEX IF NOT EXISTS order_edits_order_kind ON order_edits (
  order_id,
  kind,
  line_id,
  created_at,
  id
);
