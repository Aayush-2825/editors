-- A4.3 (ARCHITECTURE §7.3): rights of `app_runtime`. Grants only; no schema change.
-- A database on a server without the roles (a throwaway one) is left as it is;
-- `pnpm db:roles` applies the same grants later. The append-only tables below are
-- `APPEND_ONLY_TABLES` in `src/roles.ts`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    RAISE NOTICE 'app_migrator or app_runtime is missing; run "pnpm db:roles" to create them and grant access.';
    RETURN;
  END IF;

  GRANT USAGE ON SCHEMA public TO app_runtime;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
  ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
  ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;

  REVOKE UPDATE, DELETE ON public.audit_logs FROM app_runtime;
  REVOKE UPDATE, DELETE ON public.review_decisions FROM app_runtime;
  REVOKE UPDATE, DELETE ON public.editor_ledger_entries FROM app_runtime;
END
$$;
