-- Currency preflight for the billing tables. Read only: one transaction that cannot write, rolled back.
-- Prints counts only. Run it before the migrations (0033 adds a CHECK that allows USD and INR) and
-- again after them. It reads nothing that migration adds, so it works on both sides of it.
--
--   psql -v ON_ERROR_STOP=1 -f scripts/currency-preflight.sql "<database url>"
--
-- STOP:   do not migrate, or do not rely on the figures. Report it; delete and rewrite nothing.
-- REVIEW: allowed by the database, but a person looks before automatic billing is switched on.
BEGIN TRANSACTION READ ONLY;

WITH invoices AS (
  SELECT workspace_id, currency,
         currency !~ '\S' AS missing,
         currency ~ '\S' AND currency NOT IN ('USD', 'INR') AS unsupported
    FROM workspace_invoices
), findings (position, "check", "count", bad) AS (
  SELECT 1, 'invoices', count(*), NULL FROM invoices
  UNION ALL
  SELECT 2, 'invoices with a missing currency', count(*), 'STOP' FROM invoices WHERE missing
  UNION ALL
  SELECT 3, 'invoices with an unsupported currency', count(*), 'STOP' FROM invoices WHERE unsupported
  UNION ALL
  SELECT 4, 'workspaces with a missing or unsupported currency', count(DISTINCT workspace_id), 'STOP'
    FROM invoices WHERE missing OR unsupported
  UNION ALL
  SELECT 5, 'workspaces with more than one currency', count(*), 'REVIEW'
    FROM (SELECT 1 FROM invoices WHERE NOT missing GROUP BY workspace_id HAVING count(DISTINCT currency) > 1) mixed
  UNION ALL
  SELECT 6, 'duplicate external ids', count(*), 'STOP'
    FROM (SELECT 1 FROM workspace_invoices WHERE external_id IS NOT NULL
           GROUP BY provider, external_id HAVING count(*) > 1) repeated
)
SELECT "check", "count",
       CASE WHEN bad IS NULL THEN 'info' WHEN "count" = 0 THEN 'ok' ELSE bad END AS verdict
  FROM findings
 ORDER BY position;

ROLLBACK;
