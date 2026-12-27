-- The HR system is called Houzs HRMS and lives at hrms.houzscentury.com; the hub still showed its old name.
-- Its key is replaced too: the old one was never carried over to the HRMS Worker, so no health report came in.
-- api_key_hash is the SHA-256 of a random 256-bit key held only in the Workers' IT_HUB_API_KEY secret; a hash of
-- a random key reveals nothing, so it is safe to keep here.
UPDATE systems SET name = 'Houzs HRMS', api_key_hash = '66bd101453fe1ae51c410ed19e60ab0263d12de8ed5459670d79a41cee3252f9' WHERE code = 'HR'; -- gitleaks:allow (a hash, not a key)
UPDATE health_targets SET name = 'Houzs HRMS' WHERE system_code = 'HR' AND name = 'Houzs HRIS';
-- REVERSAL: UPDATE systems SET name = 'Houzs HRIS' WHERE code = 'HR'; UPDATE health_targets SET name = 'Houzs HRIS' WHERE system_code = 'HR' AND name = 'Houzs HRMS'; the key is replaced with `node scripts/issue-api-key.mjs HR`.
