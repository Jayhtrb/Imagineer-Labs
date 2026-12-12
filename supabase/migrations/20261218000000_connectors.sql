-- ════════════════════════════════════════════════════════════════════════════
-- Connectors — user-supplied MCP servers executed by the trusted render worker
--
-- The web app never spawns processes. Admins register a connector; the worker
-- claims `connector_jobs`, runs the MCP tool, stores text/binary outputs and
-- records the result. Outputs can be imported into the asset library and used
-- in a composition, which the normal render pipeline then encodes.
--
-- SECURITY: a connector can run arbitrary commands on the worker host. Only
-- workspace admins may create/enable/run connectors; RLS enforces it and the
-- worker uses the service role. Secrets are NOT stored: config values may use
-- `${ENV:NAME}` placeholders resolved from the worker's environment.
-- ════════════════════════════════════════════════════════════════════════════

create type public.connector_kind as enum ('mcp_stdio', 'mcp_http');
create type public.connector_job_kind as enum ('discover', 'call');
create type public.connector_job_status as enum ('queued', 'running', 'succeeded', 'failed');

create table public.connectors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 500),
  kind public.connector_kind not null,
  -- mcp_stdio: { command, args[], env? }   mcp_http: { url, headers? }
  config jsonb not null default '{}'
    check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384),
  tools jsonb check (tools is null or jsonb_typeof(tools) = 'array'),
  status text not null default 'untested'
    check (status in ('untested', 'ready', 'error', 'disabled')),
  enabled boolean not null default true,
  last_error text check (char_length(last_error) <= 1000),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, name)
);

create index connectors_workspace_idx on public.connectors (workspace_id, created_at desc);

create trigger connectors_set_updated_at
  before update on public.connectors
  for each row execute function private.set_updated_at();

create table public.connector_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connector_id uuid not null references public.connectors (id) on delete cascade,
  kind public.connector_job_kind not null,
  tool_name text check (tool_name is null or char_length(tool_name) <= 200),
  arguments jsonb not null default '{}'
    check (jsonb_typeof(arguments) = 'object' and pg_column_size(arguments) <= 65536),
  status public.connector_job_status not null default 'queued',
  -- { text, images:[{path,mimeType,name}], files:[...], isError, durationMs }
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  error text check (char_length(error) <= 1000),
  attempts integer not null default 0 check (attempts >= 0),
  worker_id text,
  locked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index connector_jobs_workspace_idx on public.connector_jobs (workspace_id, created_at desc);
create index connector_jobs_queue_idx on public.connector_jobs (status, created_at)
  where status in ('queued', 'running');

-- ─── RLS: members read, admins mutate ───────────────────────────────────────
alter table public.connectors enable row level security;
alter table public.connector_jobs enable row level security;

create policy "connectors: members read"
  on public.connectors for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "connectors: admins insert"
  on public.connectors for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'admin'));

create policy "connectors: admins update"
  on public.connectors for update to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'))
  with check (private.has_workspace_role(workspace_id, 'admin'));

create policy "connectors: admins delete"
  on public.connectors for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

create policy "connector_jobs: members read"
  on public.connector_jobs for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "connector_jobs: admins insert"
  on public.connector_jobs for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'admin'));

create policy "connector_jobs: admins delete"
  on public.connector_jobs for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

revoke all on public.connectors from anon, authenticated;
revoke all on public.connector_jobs from anon, authenticated;
grant select, insert, update, delete on public.connectors to authenticated;
grant select, insert, delete on public.connector_jobs to authenticated;

-- ─── Worker RPCs (service role only) ────────────────────────────────────────
create or replace function public.claim_connector_job(
  p_worker_id text,
  p_stale_seconds integer default 300
)
returns setof public.connector_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  job_id uuid;
begin
  update public.connector_jobs
     set status = 'failed', error = 'Connector worker stopped responding.',
         finished_at = now(), locked_at = null
   where status = 'running' and attempts >= 3
     and locked_at < now() - make_interval(secs => p_stale_seconds);

  select id into job_id from public.connector_jobs
   where status = 'queued'
      or (status = 'running' and attempts < 3
          and locked_at < now() - make_interval(secs => p_stale_seconds))
   order by created_at, id
   for update skip locked
   limit 1;

  if job_id is null then
    return;
  end if;

  return query
    update public.connector_jobs
       set status = 'running', attempts = attempts + 1,
           worker_id = left(p_worker_id, 100), locked_at = now(),
           started_at = coalesce(started_at, now()), error = null
     where id = job_id
    returning *;
end;
$$;

create or replace function public.complete_connector_job(p_job_id uuid, p_result jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.connector_jobs
     set status = 'succeeded', result = p_result, error = null,
         finished_at = now(), locked_at = null
   where id = p_job_id;
end;
$$;

create or replace function public.fail_connector_job(p_job_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.connector_jobs
     set status = 'failed', error = left(coalesce(p_error, 'Unknown error.'), 1000),
         finished_at = now(), locked_at = null
   where id = p_job_id;
end;
$$;

create or replace function public.save_connector_tools(
  p_connector_id uuid,
  p_tools jsonb,
  p_status text,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.connectors
     set tools = p_tools, status = left(p_status, 20), last_error = left(p_error, 1000),
         updated_at = now()
   where id = p_connector_id;
end;
$$;

revoke all on function
  public.claim_connector_job(text, integer),
  public.complete_connector_job(uuid, jsonb),
  public.fail_connector_job(uuid, text),
  public.save_connector_tools(uuid, jsonb, text, text)
from public, anon, authenticated;

grant execute on function
  public.claim_connector_job(text, integer),
  public.complete_connector_job(uuid, jsonb),
  public.fail_connector_job(uuid, text),
  public.save_connector_tools(uuid, jsonb, text, text)
to service_role;

-- ─── Storage: connector outputs ─────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'connectors', 'connectors', false, 52428800,
  array[
    'image/png', 'image/jpeg', 'image/webp',
    'video/mp4', 'video/webm',
    'model/gltf-binary', 'application/octet-stream'
  ]
)
on conflict (id) do nothing;

create policy "connectors: members read files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'connectors'
    and private.is_workspace_member(private.try_uuid((storage.foldername(objects.name))[1]))
  );
