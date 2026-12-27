-- Beside opening each system's page, the hub asks its database a few real questions in every run;
-- see services/health/database-check.ts. db_check_url empty = this system's database is not asked.
-- db_asked 0 = the address does not answer such questions yet. db_ms is the slowest good answer.
-- The hub's own row needs no address: the hub asks its own database directly.
-- REVERSAL: DELETE FROM health_targets WHERE updated_by = 'migration' AND check_url IN ('https://hrms.houzscentury.com/login', 'https://pos.2990shome.com/login', 'https://pos.carresofficial.com/login'); ALTER TABLE health_days DROP COLUMN db_stuck_minutes; ALTER TABLE health_checks DROP COLUMN db_asked, DROP COLUMN db_failed, DROP COLUMN db_ms, DROP COLUMN db_error; ALTER TABLE health_targets DROP COLUMN db_check_url;
ALTER TABLE health_targets ADD COLUMN db_check_url TEXT CHECK (db_check_url ~ '^https://');
ALTER TABLE health_checks ADD COLUMN db_asked INTEGER, ADD COLUMN db_failed INTEGER, ADD COLUMN db_ms INTEGER, ADD COLUMN db_error TEXT;
ALTER TABLE health_days ADD COLUMN db_stuck_minutes INTEGER NOT NULL DEFAULT 0;

UPDATE health_targets SET db_check_url = known.db_check_url
FROM (VALUES
  ('https://autocount-sync-api.houzs-erp.workers.dev/health', 'https://autocount-sync-api.houzs-erp.workers.dev/health/db'),
  ('https://erp.hookka.com/api/health', 'https://erp.hookka.com/api/pg-ping'),
  ('https://erp.theconts.com/login', 'https://erp.theconts.com/api/health/db'),
  ('https://conts-scm-engine.conts-erp.workers.dev/health', 'https://conts-scm-engine.conts-erp.workers.dev/health/db'),
  ('https://chat.houzscentury.com/login', 'https://chat.houzscentury.com/api/health/db'),
  ('https://erp.carresofficial.com/login', 'https://api.carresofficial.com/health/db'),
  ('https://carres-scm-engine.wwch.workers.dev/health', 'https://carres-scm-engine.wwch.workers.dev/health/db')
) AS known (check_url, db_check_url)
WHERE health_targets.check_url = known.check_url;

-- Three systems nobody was watching. Carres POS lives on the Carres ERP database, so both name one address.
INSERT INTO health_targets (name, system_code, check_url, db_check_url, sort, created_at, updated_at, updated_by)
SELECT fresh.name, fresh.system_code, fresh.check_url, fresh.db_check_url,
  (SELECT COALESCE(MAX(sort), 0) FROM health_targets) + fresh.place, now()::text, now()::text, 'migration'
FROM (VALUES
  (1, 'Houzs HRIS', 'HR', 'https://hrms.houzscentury.com/login', 'https://api.hrms.houzscentury.com/health/db'),
  (2, '2990s POS', '2990', 'https://pos.2990shome.com/login', 'https://api.2990shome.com/health/db'),
  (3, 'Carres POS', 'CPOS', 'https://pos.carresofficial.com/login', 'https://api.carresofficial.com/health/db')
) AS fresh (place, name, system_code, check_url, db_check_url)
WHERE NOT EXISTS (
  SELECT 1 FROM health_targets WHERE rtrim(health_targets.check_url, '/') IN (fresh.check_url, regexp_replace(fresh.check_url, '/login$', ''))
);
