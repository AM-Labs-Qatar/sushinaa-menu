ALTER TABLE cashier_shifts ADD COLUMN business_date TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS cashier_shifts_one_per_branch_day ON cashier_shifts(branch_id, business_date) WHERE business_date IS NOT NULL;
