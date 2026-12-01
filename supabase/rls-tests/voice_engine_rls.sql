-- Voice engine: isolation, roles, generation lifecycle and storage rules.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('60000000-0000-0000-0000-00000000000a', 'owner@voice.test',  '{"full_name":"Owner"}'),
  ('60000000-0000-0000-0000-00000000000b', 'other@voice.test',  '{"full_name":"Other"}'),
  ('60000000-0000-0000-0000-00000000000c', 'member@voice.test', '{"full_name":"Member"}'),
  ('60000000-0000-0000-0000-00000000000d', 'viewer@voice.test', '{"full_name":"Viewer"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = '60000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = '60000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;

insert into public.workspace_members (workspace_id, user_id, role)
  select ws, '60000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx
  union all
  select ws, '60000000-0000-0000-0000-00000000000d'::uuid, 'viewer'::public.workspace_role from ctx;

insert into public.projects (id, workspace_id, name) values
  ('70000000-0000-0000-0000-000000000001', (select ws from ctx), 'Doc'),
  ('70000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'Other');
insert into public.video_compositions (id, workspace_id, project_id, name, spec, width, height, fps, duration_in_frames) values
  ('71000000-0000-0000-0000-000000000001', (select ws from ctx), '70000000-0000-0000-0000-000000000001', 'Cut', '{}', 1280, 720, 30, 300),
  ('71000000-0000-0000-0000-000000000002', (select other_ws from ctx), '70000000-0000-0000-0000-000000000002', 'Theirs', '{}', 1280, 720, 30, 300);

-- An ElevenLabs connection in each workspace (as created by the API Hub).
insert into public.api_credentials (id, workspace_id, provider, label, key_hint) values
  ('72000000-0000-0000-0000-000000000001', (select ws from ctx), 'elevenlabs', 'Voices', '…abcd'),
  ('72000000-0000-0000-0000-000000000002', (select other_ws from ctx), 'elevenlabs', 'Theirs', '…wxyz');

create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;

-- ── Member: cast, scripts, generation lifecycle ─────────────────────────────
set role authenticated;
select pg_temp.act_as('60000000-0000-0000-0000-00000000000c');

do $$
declare
  ws uuid := (select ws from ctx);
  gen uuid;
  gen2 uuid;
begin
  insert into public.voice_characters (id, workspace_id, project_id, name, voice_provider, credential_id, voice_id, voice_name, model_id, language, settings)
  values ('73000000-0000-0000-0000-000000000001', ws, '70000000-0000-0000-0000-000000000001', 'Narrator', 'elevenlabs',
          '72000000-0000-0000-0000-000000000001', 'voice-abc', 'Ann', 'eleven_multilingual_v2', 'en', '{"stability":0.5}');

  insert into public.narration_segments (id, workspace_id, project_id, composition_id, scene_id, role, character_id, script, language)
  values ('74000000-0000-0000-0000-000000000001', ws, '70000000-0000-0000-0000-000000000001', '71000000-0000-0000-0000-000000000001',
          'intro', 'voiceover', '73000000-0000-0000-0000-000000000001', 'Welcome to the documentary.', 'en');
  insert into public.narration_segments (id, workspace_id, project_id, script, voice_provider, voice_id)
  values ('74000000-0000-0000-0000-000000000002', ws, '70000000-0000-0000-0000-000000000001', 'Mock line.', 'mock', 'mock-aria');

  -- A segment needs a voice source.
  begin
    insert into public.narration_segments (workspace_id, project_id, script) values (ws, '70000000-0000-0000-0000-000000000001', 'No voice');
    raise exception 'expected voice source check';
  exception when check_violation then null;
  end;

  -- Cannot reference another workspace's connection or composition.
  begin
    insert into public.voice_characters (workspace_id, project_id, name, voice_provider, credential_id, voice_id)
    values (ws, '70000000-0000-0000-0000-000000000001', 'Thief', 'elevenlabs', '72000000-0000-0000-0000-000000000002', 'x');
    raise exception 'expected cross-tenant credential to be rejected';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into public.narration_segments (workspace_id, project_id, composition_id, script, voice_provider, voice_id)
    values (ws, '70000000-0000-0000-0000-000000000001', '71000000-0000-0000-0000-000000000002', 'x', 'mock', 'mock-aria');
    raise exception 'expected cross-tenant composition to be rejected';
  exception when foreign_key_violation then null;
  end;

  -- Start → complete: snapshot preserved, take selected.
  gen := public.start_voice_generation('74000000-0000-0000-0000-000000000001', 'elevenlabs', 'voice-abc',
    'Welcome to the documentary.', 'elevenlabs', '72000000-0000-0000-0000-000000000001', 'eleven_multilingual_v2', 'Ann', 'en', '{"stability":0.5}');
  assert (select status from public.voice_generations where id = gen) = 'generating', 'generation started';

  begin
    perform public.complete_voice_generation(gen, (select other_ws from ctx) || '/x/y.wav', 'audio/wav', 1000, 24000, 27, '[]', 'provider');
    raise exception 'expected foreign path to be rejected';
  exception when invalid_parameter_value then null;
  end;

  assert public.complete_voice_generation(gen, ws || '/74000000-0000-0000-0000-000000000001/' || gen || '.wav',
    'audio/wav', 1830, 24000, 27, '[{"text":"Welcome","startMs":0,"endMs":400}]', 'provider', '["note"]'), 'completes';
  assert (select current_generation_id from public.narration_segments where id = '74000000-0000-0000-0000-000000000001') = gen, 'take selected';
  assert not public.complete_voice_generation(gen, ws || '/74000000-0000-0000-0000-000000000001/' || gen || '.wav',
    'audio/wav', 1, 1, 1, '[]', 'provider'), 'completed takes are immutable';
  assert (select duration_ms from public.voice_generations where id = gen) = 1830, 'metadata kept';

  -- Regenerate: a new take; the old one remains and can be re-selected.
  gen2 := public.start_voice_generation('74000000-0000-0000-0000-000000000001', 'elevenlabs', 'voice-abc',
    'Welcome back.', 'elevenlabs', '72000000-0000-0000-0000-000000000001');
  assert public.fail_voice_generation(gen2, 'quota', 'quota_exceeded'), 'fail';
  assert (select status from public.voice_generations where id = gen2) = 'failed', 'failed take recorded';
  assert (select current_generation_id from public.narration_segments where id = '74000000-0000-0000-0000-000000000001') = gen, 'failed take not selected';
  begin
    perform public.select_voice_generation('74000000-0000-0000-0000-000000000001', gen2);
    raise exception 'expected failed take to be unselectable';
  exception when invalid_parameter_value then null;
  end;
  assert (select count(*) from public.voice_generations where segment_id = '74000000-0000-0000-0000-000000000001') = 2, 'history kept';

  -- Paid providers need a connection; the mock does not.
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000001', 'elevenlabs', 'v', 'x');
    raise exception 'expected connection requirement';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000001', 'elevenlabs', 'v', 'x', 'elevenlabs', '72000000-0000-0000-0000-000000000002');
    raise exception 'expected foreign connection to be rejected';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000001', 'elevenlabs', 'v', 'x', 'openai', '72000000-0000-0000-0000-000000000001');
    raise exception 'expected provider mismatch to be rejected';
  exception when insufficient_privilege then null;
  end;
  perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'Mock line.');

  -- Takes are read-only outside the RPCs.
  begin
    update public.voice_generations set duration_ms = 1;
    raise exception 'expected direct update to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.voice_generations (workspace_id, segment_id, voice_provider, voice_id, script)
    values (ws, '74000000-0000-0000-0000-000000000002', 'mock', 'v', 'x');
    raise exception 'expected direct insert to be denied';
  exception when insufficient_privilege then null;
  end;

  -- Concurrency cap (2 generating so far incl. the mock one).
  perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'a');
  perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'b');
  perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'c');
  perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'd');
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'e');
    raise exception 'expected generation limit';
  exception when program_limit_exceeded then null;
  end;
end $$;

-- ── Storage: uploads only to a generating take's own path ───────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  g public.voice_generations;
begin
  select * into g from public.voice_generations where status = 'generating' limit 1;
  insert into storage.objects (bucket_id, name) values ('voice', g.workspace_id || '/' || g.segment_id || '/' || g.id || '.wav');
  begin
    insert into storage.objects (bucket_id, name) values ('voice', ws || '/anything.wav');
    raise exception 'expected arbitrary path to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name)
      select 'voice', workspace_id || '/' || segment_id || '/' || id || '.wav' from public.voice_generations where status = 'succeeded' limit 1;
    raise exception 'expected overwrite of a completed take path to be denied';
  exception when insufficient_privilege then null;
  end;
  assert (select count(*) from storage.objects where bucket_id = 'voice') = 1, 'member reads own audio';
end $$;

-- ── Viewer: read-only ───────────────────────────────────────────────────────
select pg_temp.act_as('60000000-0000-0000-0000-00000000000d');
do $$
begin
  assert (select count(*) from public.narration_segments) = 2, 'viewer reads scripts';
  assert (select count(*) from public.voice_generations) > 0, 'viewer reads takes';
  update public.narration_segments set script = 'Viewer edit';
  assert (select count(*) from public.narration_segments where script = 'Viewer edit') = 0, 'viewer cannot edit';
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'x');
    raise exception 'expected viewer generation to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Other tenant ────────────────────────────────────────────────────────────
select pg_temp.act_as('60000000-0000-0000-0000-00000000000b');
do $$
begin
  assert (select count(*) from public.voice_characters) = 0, 'no foreign cast';
  assert (select count(*) from public.narration_segments) = 0, 'no foreign scripts';
  assert (select count(*) from public.voice_generations) = 0, 'no foreign takes';
  assert (select count(*) from storage.objects where bucket_id = 'voice') = 0, 'no foreign audio';
  begin
    perform public.start_voice_generation('74000000-0000-0000-0000-000000000002', 'mock', 'mock-aria', 'x');
    raise exception 'expected cross-tenant generation to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.select_voice_generation('74000000-0000-0000-0000-000000000001', '74000000-0000-0000-0000-000000000009');
    raise exception 'expected cross-tenant selection to be denied';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ── Usage units & cascades ──────────────────────────────────────────────────
select pg_temp.act_as('60000000-0000-0000-0000-00000000000c');
do $$
declare ws uuid := (select ws from ctx);
begin
  insert into public.api_usage_events (workspace_id, credential_id, provider, model, operation, succeeded, input_tokens, unit)
  values (ws, '72000000-0000-0000-0000-000000000001', 'elevenlabs', 'eleven_multilingual_v2', 'voice.tts', true, 27, 'characters');
  assert (select unit from public.api_usage_summary(ws, now() - interval '1 day') where model = 'eleven_multilingual_v2') = 'characters', 'usage by unit';
  assert (select input_tokens from public.api_usage_summary(ws, now() - interval '1 day') where model = 'eleven_multilingual_v2') = 27, 'characters summed';
end $$;

reset role;
do $$
begin
  -- Removing the API Hub connection keeps characters and takes (provider-independent audio).
  delete from public.api_credentials where id = '72000000-0000-0000-0000-000000000001';
  assert (select credential_id from public.voice_characters where name = 'Narrator') is null, 'character survives connection removal';
  assert (select count(*) from public.voice_generations where status = 'succeeded') = 1, 'audio history survives';
  -- Deleting the composition keeps the script (unlinked); deleting the project removes everything.
  delete from public.video_compositions where id = '71000000-0000-0000-0000-000000000001';
  assert (select composition_id from public.narration_segments where id = '74000000-0000-0000-0000-000000000001') is null, 'segment unlinked';
  delete from public.projects where id = '70000000-0000-0000-0000-000000000001';
  assert (select count(*) from public.voice_generations) = 0, 'takes cascade with project';
end $$;

\echo 'voice engine RLS tests passed'
