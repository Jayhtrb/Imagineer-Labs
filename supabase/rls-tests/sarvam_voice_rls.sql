-- Sarvam AI voice provider: provider/credential binding, request ids on takes
-- and usage events, unchanged isolation.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('61000000-0000-0000-0000-00000000000a', 'owner@sarvam.test', '{"full_name":"Owner"}'),
  ('61000000-0000-0000-0000-00000000000b', 'other@sarvam.test', '{"full_name":"Other"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '61000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '61000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.projects (id, workspace_id, name) values
  ('75000000-0000-0000-0000-000000000001', (select ws from ctx), 'Indic doc');
insert into public.api_credentials (id, workspace_id, provider, label, key_hint) values
  ('76000000-0000-0000-0000-000000000001', (select ws from ctx), 'sarvam', 'Sarvam', '…abcd'),
  ('76000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'sarvam', 'Theirs', '…wxyz'),
  ('76000000-0000-0000-0000-000000000003', (select ws from ctx), 'elevenlabs', 'Eleven', '…efgh');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

set role authenticated;
select pg_temp.act_as('61000000-0000-0000-0000-00000000000a');

do $$
declare
  ws uuid := (select ws from ctx);
  gen uuid;
  gen2 uuid;
begin
  insert into public.narration_segments (id, workspace_id, project_id, script, language, voice_provider, credential_id, voice_id, model_id, settings)
  values ('77000000-0000-0000-0000-000000000001', ws, '75000000-0000-0000-0000-000000000001', 'नमस्ते', 'hi-IN',
          'sarvam', '76000000-0000-0000-0000-000000000001', 'roopa_hi_narration', 'bulbul:v4-flash',
          '{"speed":1.1,"pitch":0.2,"loudness":1.2,"temperature":0.5,"sampleRate":24000}');

  -- A Sarvam take must use a Sarvam connection from the same workspace.
  begin
    perform public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'x',
      'sarvam', '76000000-0000-0000-0000-000000000002');
    raise exception 'expected foreign Sarvam connection to be rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'x',
      'sarvam', '76000000-0000-0000-0000-000000000003');
    raise exception 'expected connection/provider mismatch to be rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'x');
    raise exception 'expected connection requirement';
  exception when invalid_parameter_value then null;
  end;

  -- Success keeps the provider request id, settings and language snapshot.
  gen := public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'नमस्ते',
    'sarvam', '76000000-0000-0000-0000-000000000001', 'bulbul:v4-flash', 'Roopa · narration', 'hi-IN',
    '{"speed":1.1,"pitch":0.2,"loudness":1.2,"temperature":0.5,"sampleRate":24000}');
  assert public.complete_voice_generation(gen, ws || '/77000000-0000-0000-0000-000000000001/' || gen || '.wav',
    'audio/wav', 900, 24000, 6, '[]', 'estimated', '[]', true, '20261202_req-ok'), 'completes';
  assert (select provider_request_id from public.voice_generations where id = gen) = '20261202_req-ok', 'request id kept';
  assert (select settings->>'pitch' from public.voice_generations where id = gen) = '0.2', 'settings snapshot kept';
  assert (select language from public.voice_generations where id = gen) = 'hi-IN', 'language kept';

  -- Failure keeps the request id too; the earlier take stays selected.
  gen2 := public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'नमस्ते',
    'sarvam', '76000000-0000-0000-0000-000000000001', 'bulbul:v4-flash');
  assert public.fail_voice_generation(gen2, 'Rate limited', 'rate_limited', '20261202_req-429'), 'fails';
  assert (select provider_request_id from public.voice_generations where id = gen2) = '20261202_req-429', 'failure request id kept';
  assert (select current_generation_id from public.narration_segments where id = '77000000-0000-0000-0000-000000000001') = gen, 'previous take kept';

  -- Existing callers (no request id) still work.
  gen2 := public.start_voice_generation('77000000-0000-0000-0000-000000000001', 'sarvam', 'roopa_hi_narration', 'x',
    'sarvam', '76000000-0000-0000-0000-000000000001');
  assert public.fail_voice_generation(gen2, 'x', 'error'), 'legacy fail signature';

  -- Usage events record Sarvam with a request id; over-long ids are refused.
  insert into public.api_usage_events (workspace_id, credential_id, provider, model, operation, succeeded, input_tokens, unit, latency_ms, provider_request_id)
  values (ws, '76000000-0000-0000-0000-000000000001', 'sarvam', 'bulbul:v4-flash', 'voice.tts', true, 6, 'characters', 820, '20261202_req-ok');
  begin
    insert into public.api_usage_events (workspace_id, credential_id, provider, operation, succeeded, provider_request_id)
    values (ws, '76000000-0000-0000-0000-000000000001', 'sarvam', 'voice.tts', true, repeat('x', 201));
    raise exception 'expected long request id to be refused';
  exception when check_violation then null;
  end;
  assert (select count(*) from public.api_usage_events where provider = 'sarvam' and provider_request_id = '20261202_req-ok') = 1, 'usage recorded';
end $$;

-- The other workspace sees none of it.
select pg_temp.act_as('61000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.voice_generations) = 0, 'takes isolated';
  assert (select count(*) from public.api_usage_events where provider = 'sarvam') = 0, 'usage isolated';
end $$;
reset role;
\echo 'Sarvam voice RLS tests passed'
