-- Creates the database roles (ARCHITECTURE §7.3) when the Postgres volume is new.
-- Runs once, from /docker-entrypoint-initdb.d, as the superuser. An existing
-- database gets the same roles from `pnpm db:roles`. Table rights are granted by
-- migration 0013.
\set ON_ERROR_STOP on
-- \getenv leaves a variable alone when the environment variable is unset.
\set migrator_password ''
\set runtime_password ''
\getenv migrator_password APP_MIGRATOR_PASSWORD
\getenv runtime_password APP_RUNTIME_PASSWORD

SELECT :'migrator_password' = '' OR :'runtime_password' = '' AS password_missing \gset
\if :password_missing
  DO $$ BEGIN RAISE EXCEPTION 'APP_MIGRATOR_PASSWORD and APP_RUNTIME_PASSWORD must be set'; END $$;
\endif

CREATE ROLE app_migrator LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD :'migrator_password';
CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS PASSWORD :'runtime_password';

ALTER DATABASE :"DBNAME" OWNER TO app_migrator;
ALTER SCHEMA public OWNER TO app_migrator;
GRANT CONNECT ON DATABASE :"DBNAME" TO app_runtime;
