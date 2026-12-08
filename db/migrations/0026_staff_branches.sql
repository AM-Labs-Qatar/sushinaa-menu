CREATE TABLE IF NOT EXISTS staff_user_branches (
  user_id TEXT NOT NULL REFERENCES staff_users(id),
  branch_id TEXT NOT NULL,
  PRIMARY KEY (user_id, branch_id)
);
ALTER TABLE staff_sessions ADD COLUMN active_branch_id TEXT;
INSERT OR IGNORE INTO staff_user_branches (user_id, branch_id)
  SELECT id, branch_id FROM staff_users WHERE branch_id IS NOT NULL;
