-- Cluster-wide Supabase API roles. Used ONLY by scripts/test-migrations.sh.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
