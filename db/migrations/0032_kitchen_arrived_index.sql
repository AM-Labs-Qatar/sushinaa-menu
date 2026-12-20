-- Changed-poll queries for the all-branches board. Both index only kitchen-visible,
-- non-voided orders, like orders_kitchen_sort.
-- Arrival count (customer_arrived_at>?): only arrived orders are indexed, so no
-- other order query picks this index.
CREATE INDEX IF NOT EXISTS orders_kitchen_arrived ON orders (
  customer_arrived_at,
  branch_id
) WHERE customer_arrived_at IS NOT NULL
  AND voided_at IS NULL
  AND ((COALESCE(order_surface, 'pickup') = 'pickup' AND (payment_method='pay_at_pickup' OR paid_at IS NOT NULL)) OR (order_surface = 'staff'));

-- All-branches cursor list and count: branch_id IS NOT NULL is a range, so
-- orders_kitchen_sort cannot seek the sort key without table statistics.
CREATE INDEX IF NOT EXISTS orders_kitchen_sort_all ON orders (
  COALESCE(paid_at, created_at),
  id
) WHERE voided_at IS NULL
  AND ((COALESCE(order_surface, 'pickup') = 'pickup' AND (payment_method='pay_at_pickup' OR paid_at IS NOT NULL)) OR (order_surface = 'staff'));
