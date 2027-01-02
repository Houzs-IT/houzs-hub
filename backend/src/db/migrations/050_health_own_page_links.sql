-- The System Health pages of Houzs ERP, Hookka ERP and The Conts were removed on 2 Jan 2027: their figures are here now.
-- "Open its own page" would only lead to a page that says so. Only the addresses known from the first set-up are emptied.
-- RE-RUN: safe, a second run finds nothing to change.
-- REVERSAL: UPDATE health_targets SET page_url = 'https://erp.houzscentury.com/system-health' WHERE system_code = 'HC' AND page_url = ''; the same for HK with 'https://erp.hookka.com/admin/health' and for CONTS with the address in 003_system_health.sql.
UPDATE health_targets SET page_url = ''
  WHERE system_code IN ('HC', 'HK', 'CONTS')
    AND page_url ~ '^https://[a-z0-9.-]+/(system-health|admin/health|system/health)/?$';
