-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Universal API Hub
--
-- api_credentials          connection profiles (metadata only, member-readable)
-- api_credential_secrets   AES-256-GCM ciphertext; NO direct table access for
--                          any API role — only via role-checked RPCs below.
--                          The encryption key lives only in the web server's env,
--                          so the database never holds plaintext keys.
-- api_credential_models    models discovered per connection
-- api_usage_events         append-only usage / cost ledger
-- api_model_pricing        reference prices (global, service-role managed)
-- api_hub_settings         per-workspace budget settings
--
-- Permissions: viewer = read · member = test connections, record usage
--              admin  = add / replace / remove credentials, budgets
-- ════════════════════════════════════════════════════════════════════════════

-- Keep in sync with packages/providers/src/catalog.ts
create type public.ai_provider as enum (
  'openai', 'anthropic', 'gemini', 'deepseek', 'groq', 'huggingface', 'openai_compatible'
);

-- Keep in sync with packages/providers/src/types.ts (ConnectionStatus)
create type public.api_connection_status as enum (
  'untested', 'healthy', 'invalid_key', 'rate_limited', 'unreachable', 'error'
);

-- ─── Connection profiles ────────────────────────────────────────────────────
create table public.api_credentials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider public.ai_provider not null,
  label text not null check (char_length(label) between 1 and 60),
  base_url text check (
    base_url is null
    or (char_length(base_url) <= 500 and base_url ~ '^https?://[^\s/$.?#][^\s]*$')
  ),
  key_hint text not null check (char_length(key_hint) <= 32),
  status public.api_connection_status not null default 'untested',
  status_message text check (char_length(status_message) <= 300),
  last_latency_ms integer check (last_latency_ms >= 0),
  last_tested_at timestamptz,
  models_count integer not null default 0 check (models_count >= 0),
  key_rotated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint api_credentials_label_unique unique (workspace_id, label),
  constraint api_credentials_base_url_required check (
    (provider = 'openai_compatible') = (base_url is not null)
  )
);

create index api_credentials_workspace_idx on public.api_credentials (workspace_id, provider);

create trigger api_credentials_set_updated_at
  before update on public.api_credentials
  for each row execute function private.set_updated_at();

-- ─── Encrypted secrets ──────────────────────────────────────────────────────
create table public.api_credential_secrets (
  credential_id uuid primary key references public.api_credentials (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  ciphertext text not null check (char_length(ciphertext) <= 8192),
  iv text not null check (char_length(iv) <= 64),
  auth_tag text not null check (char_length(auth_tag) <= 64),
  key_id text not null check (char_length(key_id) between 1 and 32),
  created_at timestamptz not null default now()
);

-- ─── Discovered models ──────────────────────────────────────────────────────
create table public.api_credential_models (
  credential_id uuid not null references public.api_credentials (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  model_id text not null check (char_length(model_id) <= 200),
  display_name text check (char_length(display_name) <= 200),
  owned_by text check (char_length(owned_by) <= 120),
  context_window integer check (context_window > 0),
  discovered_at timestamptz not null default now(),
  primary key (credential_id, model_id)
);

create index api_credential_models_workspace_idx on public.api_credential_models (workspace_id);

-- ─── Usage ledger ───────────────────────────────────────────────────────────
create table public.api_usage_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  credential_id uuid references public.api_credentials (id) on delete set null,
  provider public.ai_provider not null,
  model text check (char_length(model) <= 200),
  operation text not null check (operation ~ '^[a-z][a-z0-9_.]{1,47}$'),
  succeeded boolean not null,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  cost_usd numeric(14, 6) check (cost_usd >= 0),
  latency_ms integer check (latency_ms >= 0),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create index api_usage_events_workspace_time_idx
  on public.api_usage_events (workspace_id, created_at desc);
create index api_usage_events_credential_idx on public.api_usage_events (credential_id);

-- ─── Pricing reference & budgets ────────────────────────────────────────────
create table public.api_model_pricing (
  id bigint generated always as identity primary key,
  provider public.ai_provider not null,
  -- Exact model id, or a prefix ending in '*'
  model_pattern text not null check (char_length(model_pattern) <= 200),
  input_per_million_usd numeric(12, 6) not null check (input_per_million_usd >= 0),
  output_per_million_usd numeric(12, 6) not null check (output_per_million_usd >= 0),
  effective_from date not null default current_date,
  source_url text,
  unique (provider, model_pattern, effective_from)
);

create table public.api_hub_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  monthly_budget_usd numeric(12, 2) check (monthly_budget_usd >= 0),
  alert_threshold_pct smallint not null default 80 check (alert_threshold_pct between 1 and 100),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now()
);

create trigger api_hub_settings_set_updated_at
  before update on public.api_hub_settings
  for each row execute function private.set_updated_at();

-- ─── RLS ────────────────────────────────────────────────────────────────────
alter table public.api_credentials enable row level security;
alter table public.api_credential_secrets enable row level security; -- no policies: deny all
alter table public.api_credential_models enable row level security;
alter table public.api_usage_events enable row level security;
alter table public.api_model_pricing enable row level security;
alter table public.api_hub_settings enable row level security;

create policy "api_credentials: members read"
  on public.api_credentials for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "api_credentials: admins delete"
  on public.api_credentials for delete to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'));

create policy "api_credential_models: members read"
  on public.api_credential_models for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "api_usage_events: members read"
  on public.api_usage_events for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "api_usage_events: members record own"
  on public.api_usage_events for insert to authenticated
  with check (
    private.has_workspace_role(workspace_id, 'member')
    and created_by = (select auth.uid())
    and (
      credential_id is null
      or exists (
        select 1 from public.api_credentials c
        where c.id = credential_id
          and c.workspace_id = api_usage_events.workspace_id
          and c.provider = api_usage_events.provider
      )
    )
  );

create policy "api_model_pricing: authenticated read"
  on public.api_model_pricing for select to authenticated
  using (true);

create policy "api_hub_settings: members read"
  on public.api_hub_settings for select to authenticated
  using (private.is_workspace_member(workspace_id));

create policy "api_hub_settings: admins insert"
  on public.api_hub_settings for insert to authenticated
  with check (private.has_workspace_role(workspace_id, 'admin'));

create policy "api_hub_settings: admins update"
  on public.api_hub_settings for update to authenticated
  using (private.has_workspace_role(workspace_id, 'admin'))
  with check (private.has_workspace_role(workspace_id, 'admin'));

-- ─── Grants ─────────────────────────────────────────────────────────────────
revoke all on
  public.api_credentials, public.api_credential_secrets, public.api_credential_models,
  public.api_usage_events, public.api_model_pricing, public.api_hub_settings
from anon, authenticated;

grant select, delete on public.api_credentials to authenticated;
grant select on public.api_credential_models to authenticated;
grant select on public.api_model_pricing to authenticated;
grant select on public.api_usage_events to authenticated;
grant insert (
  workspace_id, credential_id, provider, model, operation, succeeded,
  input_tokens, output_tokens, cost_usd, latency_ms, created_by
) on public.api_usage_events to authenticated;
grant select, insert, update on public.api_hub_settings to authenticated;
-- api_credential_secrets: intentionally no grants.

-- ─── RPCs ───────────────────────────────────────────────────────────────────
-- All are SECURITY DEFINER with an explicit role check, because they touch the
-- secrets table that no API role can access directly.

create or replace function private.require_workspace_role(
  target_workspace uuid,
  minimum_role public.workspace_role
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not private.has_workspace_role(target_workspace, minimum_role) then
    raise exception 'Insufficient workspace permissions' using errcode = '42501';
  end if;
end;
$$;

-- Creates a connection profile and stores its encrypted key atomically.
-- The id is generated by the server because it is bound into the ciphertext (AAD).
create or replace function public.create_api_credential(
  p_id uuid,
  p_workspace_id uuid,
  p_provider public.ai_provider,
  p_label text,
  p_key_hint text,
  p_ciphertext text,
  p_iv text,
  p_auth_tag text,
  p_key_id text,
  p_base_url text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_workspace_role(p_workspace_id, 'admin');

  insert into public.api_credentials (id, workspace_id, provider, label, base_url, key_hint, created_by)
  values (p_id, p_workspace_id, p_provider, trim(p_label), p_base_url, p_key_hint, (select auth.uid()));

  insert into public.api_credential_secrets (credential_id, workspace_id, ciphertext, iv, auth_tag, key_id)
  values (p_id, p_workspace_id, p_ciphertext, p_iv, p_auth_tag, p_key_id);

  return p_id;
end;
$$;

-- Replaces the key on an existing profile; status resets until re-tested.
create or replace function public.replace_api_credential_secret(
  p_credential_id uuid,
  p_key_hint text,
  p_ciphertext text,
  p_iv text,
  p_auth_tag text,
  p_key_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select workspace_id into ws from public.api_credentials where id = p_credential_id;
  if ws is null then
    raise exception 'Credential not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'admin');

  update public.api_credential_secrets
     set ciphertext = p_ciphertext, iv = p_iv, auth_tag = p_auth_tag,
         key_id = p_key_id, created_at = now()
   where credential_id = p_credential_id;

  update public.api_credentials
     set key_hint = p_key_hint, key_rotated_at = now(), status = 'untested',
         status_message = null, last_latency_ms = null, last_tested_at = null, models_count = 0
   where id = p_credential_id;

  delete from public.api_credential_models where credential_id = p_credential_id;
end;
$$;

-- Returns ciphertext for server-side decryption. Members may use connections
-- (test, discover models, future inference). The ciphertext is useless without
-- the server-held encryption key.
create or replace function public.get_api_credential_secret(p_credential_id uuid)
returns table (
  credential_id uuid,
  workspace_id uuid,
  provider public.ai_provider,
  base_url text,
  ciphertext text,
  iv text,
  auth_tag text,
  key_id text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ws uuid;
begin
  select c.workspace_id into ws from public.api_credentials c where c.id = p_credential_id;
  if ws is null then
    raise exception 'Credential not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');

  return query
    select c.id, c.workspace_id, c.provider, c.base_url, s.ciphertext, s.iv, s.auth_tag, s.key_id
    from public.api_credentials c
    join public.api_credential_secrets s on s.credential_id = c.id
    where c.id = p_credential_id;
end;
$$;

-- Records a connection test and replaces the discovered model list.
-- p_models: [{"id": "...", "display_name": "...", "owned_by": "...", "context_window": 123}]
create or replace function public.record_api_credential_test(
  p_credential_id uuid,
  p_status public.api_connection_status,
  p_message text,
  p_latency_ms integer,
  p_models jsonb default '[]'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws uuid;
  model_count integer;
begin
  select workspace_id into ws from public.api_credentials where id = p_credential_id;
  if ws is null then
    raise exception 'Credential not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(ws, 'member');

  if p_status = 'untested' then
    raise exception 'A test result cannot be untested' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_models, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_models, '[]'::jsonb)) > 5000 then
    raise exception 'Invalid model list' using errcode = '22023';
  end if;

  -- Only replace the cached model list on success, so a transient failure keeps it.
  if p_status = 'healthy' then
    delete from public.api_credential_models where credential_id = p_credential_id;
    insert into public.api_credential_models (credential_id, workspace_id, model_id, display_name, owned_by, context_window)
    select distinct on (m ->> 'id')
      p_credential_id, ws,
      left(m ->> 'id', 200),
      left(m ->> 'display_name', 200),
      left(m ->> 'owned_by', 120),
      case when (m ->> 'context_window') ~ '^[1-9][0-9]{0,8}$' then (m ->> 'context_window')::integer end
    from jsonb_array_elements(coalesce(p_models, '[]'::jsonb)) m
    where coalesce(m ->> 'id', '') <> '';
  end if;

  select count(*) into model_count from public.api_credential_models where credential_id = p_credential_id;

  update public.api_credentials
     set status = p_status,
         status_message = left(p_message, 300),
         last_latency_ms = greatest(p_latency_ms, 0),
         last_tested_at = now(),
         models_count = model_count
   where id = p_credential_id;
end;
$$;

-- Aggregated usage for dashboards. SECURITY INVOKER: RLS on api_usage_events applies.
create or replace function public.api_usage_summary(p_workspace_id uuid, p_since timestamptz)
returns table (
  provider public.ai_provider,
  model text,
  requests bigint,
  failures bigint,
  input_tokens bigint,
  output_tokens bigint,
  cost_usd numeric,
  unpriced_requests bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    e.provider,
    e.model,
    count(*)::bigint,
    count(*) filter (where not e.succeeded)::bigint,
    coalesce(sum(e.input_tokens), 0)::bigint,
    coalesce(sum(e.output_tokens), 0)::bigint,
    coalesce(sum(e.cost_usd), 0),
    count(*) filter (where e.cost_usd is null and (e.input_tokens > 0 or e.output_tokens > 0))::bigint
  from public.api_usage_events e
  where e.workspace_id = p_workspace_id
    and e.created_at >= p_since
  group by e.provider, e.model
  order by 7 desc, 3 desc;
$$;

revoke all on function
  private.require_workspace_role(uuid, public.workspace_role),
  public.create_api_credential(uuid, uuid, public.ai_provider, text, text, text, text, text, text, text),
  public.replace_api_credential_secret(uuid, text, text, text, text, text),
  public.get_api_credential_secret(uuid),
  public.record_api_credential_test(uuid, public.api_connection_status, text, integer, jsonb),
  public.api_usage_summary(uuid, timestamptz)
from public, anon;

grant execute on function private.require_workspace_role(uuid, public.workspace_role) to authenticated;
grant execute on function
  public.create_api_credential(uuid, uuid, public.ai_provider, text, text, text, text, text, text, text),
  public.replace_api_credential_secret(uuid, text, text, text, text, text),
  public.get_api_credential_secret(uuid),
  public.record_api_credential_test(uuid, public.api_connection_status, text, integer, jsonb),
  public.api_usage_summary(uuid, timestamptz)
to authenticated;
