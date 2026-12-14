-- Development only (docker-compose.yml): lets the test suites make throwaway databases.
ALTER ROLE app_migrator CREATEDB;
