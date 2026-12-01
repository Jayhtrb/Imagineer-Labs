-- API Hub isolation & permission assertions. Run by scripts/test-migrations.sh
-- after tenancy_rls.sql (fresh users, independent of that file's fixtures).
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('10000000-0000-0000-0000-00000000000a', 'owner@hub.test',  '{"full_name":"Owner"}'),
  ('10000000-0000-0000-0000-00000000000b', 'other@hub.test',  '{"full_name":"Other"}'),
  ('10000000-0000-0000-0000-00000000000c', 'member@hub.test', '{"full_name":"Member"}'),
  ('10000000-0000-0000-0000-00000000000d', 'viewer@hub.test', '{"full_name":"Viewer"}');

-- Owner's workspace gets a member and a viewer.
create temporary table hub_ctx as
  select workspace_id as ws from public.workspace_members
  where user_id = '10000000-0000-0000-0000-00000000000a';
grant select on hub_ctx to authenticated, anon;
insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '10000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from hub_ctx
  union all
  select ws, '10000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from hub_ctx;

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

-- ── Owner (admin rights) ─────────────────────────────────────────────────────
set role authenticated;
select pg_temp.act_as('10000000-0000-0000-0000-00000000000a');

do $$
declare ws uuid := (select ws from hub_ctx);
begin
  perform public.create_api_credential('20000000-0000-0000-0000-000000000001', ws, 'openai', 'Production', 'sk-…abcd', 'Y2lwaGVy', 'aXY=', 'dGFn', 'v1', null);
  perform public.create_api_credential('20000000-0000-0000-0000-000000000002', ws, 'openai', 'Staging', 'sk-…efgh', 'Y2lwaGVy', 'aXY=', 'dGFn', 'v1', null);
  assert (select count(*) from public.api_credentials) = 2, 'multiple profiles per provider';
  assert (select status from public.api_credentials where label = 'Production') = 'untested',
    'new credentials start untested';

  -- Custom endpoints require a base URL; known providers must not carry one.
  begin
    perform public.create_api_credential(gen_random_uuid(), ws, 'openai_compatible', 'Custom', '…1234', 'Yw==', 'aXY=', 'dGFn', 'v1', null);
    raise exception 'expected base_url check';
  exception when check_violation then null;
  end;
  perform public.create_api_credential('20000000-0000-0000-0000-000000000003', ws, 'openai_compatible', 'Gateway', '…1234', 'Yw==', 'aXY=', 'dGFn', 'v1', 'https://llm.example.com/v1');

  -- Labels are unique per workspace.
  begin
    perform public.create_api_credential(gen_random_uuid(), ws, 'groq', 'Production', 'gsk_…1', 'Yw==', 'aXY=', 'dGFn', 'v1', null);
    raise exception 'expected unique label';
  exception when unique_violation then null;
  end;
end $$;

-- No API role can read the secrets table directly, not even the owner.
do $$
begin
  begin
    perform 1 from public.api_credential_secrets;
    raise exception 'expected secrets table to be inaccessible';
  exception when insufficient_privilege then null;
  end;
  -- ...nor insert into the credentials table outside the RPC.
  begin
    insert into public.api_credentials (workspace_id, provider, label, key_hint)
      values ((select ws from hub_ctx), 'groq', 'Sneaky', 'x');
    raise exception 'expected direct insert to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.api_credentials set status = 'healthy';
    raise exception 'expected direct update to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Test results replace models on success and keep them on failure.
do $$
begin
  perform public.record_api_credential_test('20000000-0000-0000-0000-000000000001', 'healthy', 'ok', 120,
    '[{"id":"gpt-a","owned_by":"openai","context_window":128000},{"id":"gpt-b"},{"id":"gpt-b"},{"id":""}]');
  assert (select models_count from public.api_credentials where label = 'Production') = 2, 'models counted';
  assert (select count(*) from public.api_credential_models) = 2, 'models stored and de-duplicated';

  perform public.record_api_credential_test('20000000-0000-0000-0000-000000000001', 'rate_limited', 'slow down', 80);
  assert (select status from public.api_credentials where label = 'Production') = 'rate_limited', 'status updated';
  assert (select models_count from public.api_credentials where label = 'Production') = 2, 'models kept on failure';

  perform public.replace_api_credential_secret('20000000-0000-0000-0000-000000000001',
    'sk-…wxyz', 'bmV3', 'aXYy', 'dGFnMg==', 'v2');
  assert (select status from public.api_credentials where label = 'Production') = 'untested', 'replace resets status';
  assert (select key_hint from public.api_credentials where label = 'Production') = 'sk-…wxyz', 'hint updated';
  assert (select count(*) from public.api_credential_models
          where credential_id = '20000000-0000-0000-0000-000000000001') = 0, 'replace clears models';
  assert (select key_id from public.get_api_credential_secret('20000000-0000-0000-0000-000000000001')) = 'v2',
    'replaced ciphertext returned';
end $$;

-- ── Member: can use, cannot manage ─────────────────────────────────────────
select pg_temp.act_as('10000000-0000-0000-0000-00000000000c');
do $$
declare ws uuid := (select ws from hub_ctx);
begin
  assert (select count(*) from public.api_credentials) = 3, 'member sees workspace connections';
  assert (select count(*) from public.get_api_credential_secret('20000000-0000-0000-0000-000000000002')) = 1,
    'member can use a connection';
  perform public.record_api_credential_test('20000000-0000-0000-0000-000000000002', 'healthy', 'ok', 50, '[]');

  insert into public.api_usage_events (workspace_id, credential_id, provider, model, operation, succeeded,
    input_tokens, output_tokens, cost_usd, latency_ms)
  values
    (ws, '20000000-0000-0000-0000-000000000002', 'openai', 'gpt-a', 'chat.completion', true, 1000, 500, 0.0125, 300),
    (ws, '20000000-0000-0000-0000-000000000002', 'openai', 'gpt-a', 'chat.completion', false, 10, 0, null, 90),
    (ws, '20000000-0000-0000-0000-000000000002', 'openai', null, 'connection_test', true, 0, 0, null, 50);

  begin
    perform public.create_api_credential(gen_random_uuid(), ws, 'groq', 'Member key', 'gsk_…1', 'Yw==', 'aXY=', 'dGFn', 'v1', null);
    raise exception 'expected member create to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.replace_api_credential_secret('20000000-0000-0000-0000-000000000002', 'x', 'Yw==', 'aXY=', 'dGFn', 'v1');
    raise exception 'expected member replace to be denied';
  exception when insufficient_privilege then null;
  end;
  delete from public.api_credentials where id = '20000000-0000-0000-0000-000000000002';
  assert (select count(*) from public.api_credentials) = 3, 'member cannot delete connections';

  -- Usage rows must be attributed to the caller and match the credential's provider.
  begin
    insert into public.api_usage_events (workspace_id, provider, operation, succeeded, created_by)
      values (ws, 'openai', 'chat.completion', true, '10000000-0000-0000-0000-00000000000a');
    raise exception 'expected spoofed created_by to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.api_usage_events (workspace_id, credential_id, provider, operation, succeeded)
      values (ws, '20000000-0000-0000-0000-000000000002', 'anthropic', 'chat.completion', true);
    raise exception 'expected provider mismatch to be denied';
  exception when insufficient_privilege then null;
  end;
  -- Usage is append-only.
  begin
    update public.api_usage_events set cost_usd = 0;
    raise exception 'expected usage update to be denied';
  exception when insufficient_privilege then null;
  end;

  assert (select requests from public.api_usage_summary(ws, now() - interval '1 day') where model = 'gpt-a') = 2,
    'summary counts requests';
  assert (select failures from public.api_usage_summary(ws, now() - interval '1 day') where model = 'gpt-a') = 1,
    'summary counts failures';
  assert (select cost_usd from public.api_usage_summary(ws, now() - interval '1 day') where model = 'gpt-a') = 0.0125,
    'summary sums cost';
  assert (select unpriced_requests from public.api_usage_summary(ws, now() - interval '1 day') where model = 'gpt-a') = 1,
    'summary flags unpriced token usage';

  -- Members cannot set budgets.
  begin
    insert into public.api_hub_settings (workspace_id, monthly_budget_usd) values (ws, 10);
    raise exception 'expected member budget insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Viewer: read-only ───────────────────────────────────────────────────────
select pg_temp.act_as('10000000-0000-0000-0000-00000000000d');
do $$
declare ws uuid := (select ws from hub_ctx);
begin
  assert (select count(*) from public.api_credentials) = 3, 'viewer sees connections';
  assert (select count(*) from public.api_usage_events) = 3, 'viewer sees usage';
  begin
    perform public.get_api_credential_secret('20000000-0000-0000-0000-000000000002');
    raise exception 'expected viewer secret access to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_api_credential_test('20000000-0000-0000-0000-000000000002', 'healthy', 'ok', 1, '[]');
    raise exception 'expected viewer test to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.api_usage_events (workspace_id, provider, operation, succeeded)
      values (ws, 'openai', 'chat.completion', true);
    raise exception 'expected viewer usage insert to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Another tenant: sees and touches nothing ────────────────────────────────
select pg_temp.act_as('10000000-0000-0000-0000-00000000000b');
do $$
declare
  ws uuid := (select ws from hub_ctx);
  other_ws uuid := (select workspace_id from public.workspace_members
                    where user_id = '10000000-0000-0000-0000-00000000000b');
begin
  assert (select count(*) from public.api_credentials) = 0, 'no cross-tenant connections';
  assert (select count(*) from public.api_credential_models) = 0, 'no cross-tenant models';
  assert (select count(*) from public.api_usage_events) = 0, 'no cross-tenant usage';
  assert (select count(*) from public.api_usage_summary(ws, now() - interval '1 day')) = 0, 'no cross-tenant summary';

  begin
    perform public.get_api_credential_secret('20000000-0000-0000-0000-000000000001');
    raise exception 'expected cross-tenant secret access to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.replace_api_credential_secret('20000000-0000-0000-0000-000000000001', 'x', 'Yw==', 'aXY=', 'dGFn', 'v1');
    raise exception 'expected cross-tenant replace to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.create_api_credential(gen_random_uuid(), ws, 'groq', 'Intrusion', 'x', 'Yw==', 'aXY=', 'dGFn', 'v1', null);
    raise exception 'expected cross-tenant create to be denied';
  exception when insufficient_privilege then null;
  end;
  -- Cannot attach another tenant's credential to own usage rows.
  begin
    insert into public.api_usage_events (workspace_id, credential_id, provider, operation, succeeded)
      values (other_ws, '20000000-0000-0000-0000-000000000001', 'openai', 'chat.completion', true);
    raise exception 'expected foreign credential reference to be denied';
  exception when insufficient_privilege then null;
  end;
  delete from public.api_credentials;
  update public.api_hub_settings set monthly_budget_usd = 0;
end $$;

-- ── Anonymous: no access ────────────────────────────────────────────────────
reset role;
set role anon;
do $$
begin
  begin
    perform public.get_api_credential_secret('20000000-0000-0000-0000-000000000001');
    raise exception 'expected anon to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Owner: budgets and deletion cascade ─────────────────────────────────────
reset role;
set role authenticated;
select pg_temp.act_as('10000000-0000-0000-0000-00000000000a');
do $$
declare ws uuid := (select ws from hub_ctx);
begin
  insert into public.api_hub_settings (workspace_id, monthly_budget_usd, alert_threshold_pct) values (ws, 50, 75);
  assert (select monthly_budget_usd from public.api_hub_settings) = 50, 'owner sets budget';

  delete from public.api_credentials where id = '20000000-0000-0000-0000-000000000002';
  assert (select count(*) from public.api_credentials) = 2, 'owner removes a connection';
end $$;

reset role;
do $$
begin
  assert (select count(*) from public.api_credential_secrets
          where credential_id = '20000000-0000-0000-0000-000000000002') = 0, 'secret deleted with connection';
  assert (select count(*) from public.api_usage_events where credential_id is null) = 3,
    'usage history survives connection removal';
  assert (select count(*) from public.api_credentials) = 2, 'other tenant could not delete';
end $$;

\echo 'api hub RLS tests passed'
