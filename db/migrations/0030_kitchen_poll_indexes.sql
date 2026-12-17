CREATE INDEX IF NOT EXISTS orders_kitchen_status ON orders (
  status,
  print_count,
  branch_id,
  updated_at,
  amended_at,
  customer_arrived_at,
  paid_at,
  created_at
) WHERE voided_at IS NULL
  AND ((COALESCE(order_surface, 'pickup') = 'pickup' AND (payment_method='pay_at_pickup' OR paid_at IS NOT NULL)) OR (order_surface = 'staff'));

CREATE INDEX IF NOT EXISTS orders_kitchen_sort ON orders (
  branch_id,
  COALESCE(paid_at, created_at),
  id
) WHERE voided_at IS NULL
  AND ((COALESCE(order_surface, 'pickup') = 'pickup' AND (payment_method='pay_at_pickup' OR paid_at IS NOT NULL)) OR (order_surface = 'staff'));
