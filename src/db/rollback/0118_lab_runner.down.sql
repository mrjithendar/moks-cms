-- Rollback of 0118_lab_runner.sql (KAN-190): drops the runner registry. The runner's credential stops working; register
-- it again after re-applying the migration.
DROP TABLE IF EXISTS "lab_runner";
