-- The hub checks itself. Its public health answer reads the database, so a lost database shows as down.
INSERT INTO health_targets (name, check_url, page_url, sort, created_at, updated_at, updated_by)
SELECT 'IT Hub', 'https://support.houzscentury.com/api/health', 'https://support.houzscentury.com/health',
  (SELECT COALESCE(MAX(sort), 0) + 1 FROM health_targets), now()::text, now()::text, 'migration'
WHERE NOT EXISTS (
  SELECT 1 FROM health_targets WHERE name = 'IT Hub' OR check_url = 'https://support.houzscentury.com/api/health'
);
-- REVERSAL: DELETE FROM health_targets WHERE check_url = 'https://support.houzscentury.com/api/health' AND updated_by = 'migration';
