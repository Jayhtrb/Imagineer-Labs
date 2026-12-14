-- ════════════════════════════════════════════════════════════════════════════
-- P2.1 Production Hardening
--   1. Budget integrity: per-run carryover usage ledger (blueprint planning,
--      re-plan blueprint planning and prior failed-run usage) so planning,
--      fallbacks, retries and automatic re-planning are charged to the same
--      production budget. `budget` remains the configured limits; this column
--      is the auditable carryover usage array.
--   2. Permission isolation: production_workers heartbeats are worker
--      bookkeeping and must not be readable across workspaces. Raw rows are
--      revoked from authenticated clients; an aggregate status RPC checks
--      workspace membership and returns only online count / latest heartbeat.
--
-- Migration history reconciliation was re-checked before writing this file:
-- all local migration versions are present in hosted
-- supabase_migrations.schema_migrations (the pre-existing hosted-only
-- 20261212220924|platform_admin row predates this work and is left untouched).
-- ════════════════════════════════════════════════════════════════════════════

alter table public.production_runs
  add column if not exists budget_carryover jsonb not null default '[]'::jsonb
    check (
      jsonb_typeof(budget_carryover) = 'array' and pg_column_size(budget_carryover) <= 65536
    );

-- Worker heartbeats are global operational state written by the service-role
-- worker. Raw rows (including active_run ids from every workspace) must not be
-- readable by authenticated users.
drop policy if exists "production_workers: authenticated read" on public.production_workers;
revoke all on public.production_workers from anon, authenticated;

create or replace function public.get_production_worker_status(p_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  result jsonb;
begin
  if not private.is_workspace_member(p_workspace_id) then
    return null;
  end if;
  select jsonb_build_object(
    'onlineCount', count(*) filter (
      where w.stopped_at is null and w.last_seen_at >= now() - interval '45 seconds'
    ),
    'latestSeenAt', max(w.last_seen_at)
  )
  into result
  from public.production_workers w;
  return coalesce(
    result,
    jsonb_build_object('onlineCount', 0, 'latestSeenAt', null)
  );
end;
$$;

revoke all on function public.get_production_worker_status(uuid) from public, anon;
grant execute on function public.get_production_worker_status(uuid) to authenticated;
