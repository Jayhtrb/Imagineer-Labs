-- Asset integrity: fail-closed completion of uploads and generated candidates.
\set ON_ERROR_STOP on

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('b0000000-0000-0000-0000-00000000000a', 'owner@integrity.test',  '{"full_name":"Owner"}'),
  ('b0000000-0000-0000-0000-00000000000b', 'other@integrity.test',  '{"full_name":"Other"}'),
  ('b0000000-0000-0000-0000-00000000000c', 'member@integrity.test', '{"full_name":"Member"}');

create temporary table ctx as
  select
    (select workspace_id from public.workspace_members where user_id = 'b0000000-0000-0000-0000-00000000000a') as ws,
    (select workspace_id from public.workspace_members where user_id = 'b0000000-0000-0000-0000-00000000000b') as other_ws;
grant select on ctx to authenticated, anon, service_role;
insert into public.workspace_members (workspace_id, user_id, role)
  select ws, 'b0000000-0000-0000-0000-00000000000c'::uuid, 'member'::public.workspace_role from ctx;
insert into public.projects (id, workspace_id, name) values
  ('b1000000-0000-0000-0000-000000000001', (select ws from ctx), 'Launch');

-- The cross-implementation test vectors (same values asserted in the
-- TypeScript tests for apps/web/src/lib/visual-assets/integrity.ts).
do $$
declare key bytea := decode('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'base64');
begin
  assert encode(extensions.hmac(convert_to(private.asset_attestation_payload('upload',
      '44444444-4444-4444-8444-444444444444', null, '33333333-3333-4333-8333-333333333333',
      '33333333-3333-4333-8333-333333333333/uploads/44444444-4444-4444-8444-444444444444.jpg', 'image/jpeg',
      1000, 640, 360, repeat('c', 64), repeat('d', 32)), 'UTF8'), key, 'sha256'), 'hex')
    = '38b51711867ef822664e9920d51824151a527ecfb4e65ee593b816bcf2f599d2', 'upload test vector';
  assert encode(extensions.hmac(convert_to(private.asset_attestation_payload('generated',
      '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
      '33333333-3333-4333-8333-333333333333/generated/11111111-1111-4111-8111-111111111111.png', 'image/png',
      2048, 512, 288, repeat('a', 64), repeat('b', 32)), 'UTF8'), key, 'sha256'), 'hex')
    = '7ff6c7c91a131168d0d4defd539bf719f4ba322070ab0c1fa96bc04723118355', 'generated test vector';
end $$;

insert into private.asset_integrity_keys (key_id, secret)
values ('test', decode('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', 'base64'));

-- The trusted server, simulated: signs with the test key (or any other).
grant usage on schema extensions to authenticated;
create function pg_temp.sign(key_id text, secret text, kind text, subject uuid, attempt uuid, ws uuid, path text,
  mime text, size bigint, w integer, h integer, sha text, md5 text) returns text language sql as $$
  select key_id || '.' || encode(extensions.hmac(convert_to(concat_ws(E'\n', 'imagineer-asset-integrity-v1', kind,
    subject::text, coalesce(attempt::text, '-'), ws::text, path, mime, size::text, w::text, h::text, sha, md5), 'UTF8'),
    decode(secret, 'base64'), 'sha256'), 'hex');
$$;
create function pg_temp.attest(kind text, subject uuid, attempt uuid, ws uuid, path text, mime text,
  size bigint, w integer, h integer, sha text, md5 text) returns text language sql as $$
  select pg_temp.sign('test', 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', kind, subject, attempt, ws, path,
    mime, size, w, h, sha, md5);
$$;
-- Storage metadata as Supabase Storage records it for a single-part upload.
create function pg_temp.meta(size bigint, mime text, md5 text) returns jsonb language sql as $$
  select jsonb_build_object('size', size, 'contentLength', size, 'mimetype', mime, 'eTag', '"' || md5 || '"',
    'cacheControl', 'max-age=3600', 'httpStatusCode', 200);
$$;
create function pg_temp.act_as(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false);
$$;
-- Registers an upload and stores an object with the given metadata.
create function pg_temp.upload(mime text, size bigint, w integer, h integer, sha text, md5 text, stored jsonb)
returns record language plpgsql as $$
declare r record;
begin
  select * into r from public.create_asset_upload((select ws from ctx), null, 'f', mime, size, w, h, sha, md5);
  insert into storage.objects (bucket_id, name, metadata) values ('assets', r.storage_path, stored);
  return r;
end $$;
-- Expects a call to fail with 22023 and a message matching `pattern`.
create function pg_temp.rejects(sql text, pattern text) returns void language plpgsql as $$
begin
  execute sql;
  raise exception 'expected rejection (%): %', pattern, sql;
exception when invalid_parameter_value then
  if sqlerrm !~* pattern then raise exception 'wrong rejection: % (wanted %)', sqlerrm, pattern; end if;
end $$;
create temporary table shared (name text primary key, id uuid, path text);
grant all on shared to authenticated;

set role authenticated;
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000c');

-- ── Valid PNG, JPEG and WebP uploads ───────────────────────────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  r record;
  m text;
  i integer := 0;
begin
  foreach m in array array['image/png', 'image/jpeg', 'image/webp'] loop
    i := i + 1;
    select * into r from pg_temp.upload(m, 1000 + i, 640, 360, repeat(i::text, 64), repeat(i::text, 32),
      pg_temp.meta(1000 + i, m, repeat(i::text, 32))) as (id uuid, storage_path text);
    assert r.storage_path like '%.' || (case m when 'image/png' then 'png' when 'image/jpeg' then 'jpg' else 'webp' end),
      'extension follows the real type';
    assert public.complete_asset_upload(r.id, pg_temp.attest('upload', r.id, null, ws, r.storage_path, m,
      1000 + i, 640, 360, repeat(i::text, 64), repeat(i::text, 32))), m || ' completes';
    assert (select status = 'ready' and verified_at is not null and integrity_key_id = 'test'
              from public.assets where id = r.id), m || ' ready and verified';
    -- Completing twice is a no-op, never a re-verification bypass.
    assert not public.complete_asset_upload(r.id, 'test.' || repeat('0', 64)), 'no second completion';
    insert into shared values ('ok_' || i, r.id, r.storage_path);
  end loop;
end $$;

-- ── Uploads: every way to fake integrity is refused ────────────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  r record;
  good text;
begin
  -- Spoofed MIME type: Storage recorded a different Content-Type than registered.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('a', 64), repeat('a', 32),
    pg_temp.meta(1000, 'image/jpeg', repeat('a', 32))) as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('a', 64), repeat('a', 32))),
    'type does not match');

  -- Spoofed content: metadata is consistent (an attacker controls it) but no
  -- trusted server vouched for the bytes.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('b', 64), repeat('b', 32),
    pg_temp.meta(1000, 'image/png', repeat('b', 32))) as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, null)', r.id), 'missing or malformed');
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id, 'test.' || repeat('f', 64)),
    'does not match the registered file');
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id, 'nokey.' || repeat('f', 64)),
    'unknown integrity key');
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.sign('test', encode(extensions.gen_random_bytes(32), 'base64'), 'upload', r.id, null, ws, r.storage_path,
      'image/png', 1000, 640, 360, repeat('b', 64), repeat('b', 32))), 'does not match the registered file');

  -- Incorrect byte size (Storage measures it) — size or contentLength.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('c', 64), repeat('c', 32),
    pg_temp.meta(999, 'image/png', repeat('c', 32))) as (id uuid, storage_path text);
  good := pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('c', 64), repeat('c', 32));
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id, good), 'size does not match');
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('c', 64), repeat('c', 32),
    pg_temp.meta(1000, 'image/png', repeat('c', 32)) || '{"contentLength": 5}') as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('c', 64), repeat('c', 32))),
    'length does not match');

  -- Missing or unverifiable Storage metadata: fail closed.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32), null)
    as (id uuid, storage_path text);
  good := pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32));
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id, good), 'no verifiable metadata');
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32),
    pg_temp.meta(1000, 'image/png', repeat('d', 32)) - 'eTag') as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32))),
    'no verifiable metadata');
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32),
    pg_temp.meta(1000, 'image/png', repeat('d', 32)) - 'size') as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32))),
    'no verifiable metadata');
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32),
    pg_temp.meta(1000, 'image/png', repeat('d', 32)) || '{"size": "1000"}') as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32))),
    'size does not match');
  -- A multipart eTag doesn't identify the content.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32),
    pg_temp.meta(1000, 'image/png', repeat('d', 32)) || '{"eTag": "\"0123456789abcdef0123456789abcdef-3\""}')
    as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32))),
    'can''t be verified');
  -- No object at all.
  select * into r from public.create_asset_upload(ws, null, 'f', 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32));
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('d', 64), repeat('d', 32))),
    'not been stored');

  -- Incorrect dimensions or hash: the server saw different values than registered.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('e', 64), repeat('e', 32),
    pg_temp.meta(1000, 'image/png', repeat('e', 32))) as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 641, 360, repeat('e', 64), repeat('e', 32))),
    'does not match the registered file');
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('9', 64), repeat('e', 32))),
    'does not match the registered file');

  -- An arbitrary file at the expected path: Storage's MD5 of the real bytes
  -- differs from the registered checksum.
  select * into r from pg_temp.upload('image/png', 1000, 640, 360, repeat('f', 64), repeat('f', 32),
    pg_temp.meta(1000, 'image/png', repeat('0', 32))) as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', r.id, null, ws, r.storage_path, 'image/png', 1000, 640, 360, repeat('f', 64), repeat('f', 32))),
    'content does not match');

  -- Replaying another asset's valid attestation.
  select * into r from pg_temp.upload('image/png', 1001, 640, 360, repeat('1', 64), repeat('1', 32),
    pg_temp.meta(1001, 'image/png', repeat('1', 32))) as (id uuid, storage_path text);
  perform pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', r.id,
    pg_temp.attest('upload', (select id from shared where name = 'ok_1'), null, ws, (select path from shared where name = 'ok_1'),
      'image/png', 1001, 640, 360, repeat('1', 64), repeat('1', 32))), 'does not match the registered file');

  -- None of the refused uploads became ready.
  assert (select count(*) from public.assets where status = 'ready') = 3, 'only the three verified uploads are ready';

  -- Direct writes stay impossible; keys and checks are private.
  begin
    update public.assets set status = 'ready' where id = r.id;
    raise exception 'expected direct status change to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from private.asset_integrity_keys;
    raise exception 'expected key table to be private';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.verify_asset_attestation('x', 'test.' || repeat('0', 64));
    raise exception 'expected verifier to be private';
  exception when insufficient_privilege then null;
  end;
  insert into shared values ('pending_upload', r.id, r.storage_path);
end $$;

-- ── Generated candidates: same guarantees ──────────────────────────────────
do $$
declare
  ws uuid := (select ws from ctx);
  c uuid[];
  attempt uuid;
  path1 text;
  path2 text;
  asset uuid;
begin
  select array_agg(x) into c from (
    select public.propose_visual_assets('b1000000-0000-0000-0000-000000000001', 'gradient', null, '16:9', 2) as x
  ) t;
  select array_agg(id order by candidate_index) into c from public.visual_assets where id = any (c);
  attempt := public.start_visual_generation(c, 'mock', 'mock-image-1', '{}');
  path1 := ws || '/generated/' || c[1] || '.png';
  path2 := ws || '/generated/' || c[2] || '.webp';

  -- Fabricated metadata through a direct RPC call: no attestation, no asset.
  insert into storage.objects (bucket_id, name, metadata) values ('assets', path1, pg_temp.meta(2048, 'image/png', repeat('a', 32)));
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/png', repeat('a', 64), repeat('a', 32), 'test.' || repeat('0', 64)), 'does not match the registered file');
  -- An upload attestation can't complete a candidate (kind and attempt are signed).
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/png', repeat('a', 64), repeat('a', 32),
    pg_temp.attest('upload', c[1], null, ws, path1, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('a', 32))),
    'does not match the registered file');
  -- Spoofed MIME: the expected path follows the claimed type, so claiming WebP
  -- for a stored PNG finds no object to vouch for.
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/webp', repeat('a', 64), repeat('a', 32),
    pg_temp.attest('generated', c[1], attempt, ws, ws || '/generated/' || c[1] || '.webp', 'image/webp', 2048, 512, 288, repeat('a', 64), repeat('a', 32))),
    'not been stored');
  -- Wrong size, wrong dimensions, wrong checksum.
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2049, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/png', repeat('a', 64), repeat('a', 32),
    pg_temp.attest('generated', c[1], attempt, ws, path1, 'image/png', 2049, 512, 288, repeat('a', 64), repeat('a', 32))),
    'size does not match');
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 300, %L, %L, %L)',
    c[1], attempt, 'image/png', repeat('a', 64), repeat('a', 32),
    pg_temp.attest('generated', c[1], attempt, ws, path1, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('a', 32))),
    'does not match the registered file');
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/png', repeat('a', 64), repeat('b', 32),
    pg_temp.attest('generated', c[1], attempt, ws, path1, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('b', 32))),
    'content does not match');
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 2048, 512, 288, %L, %L, %L)',
    c[1], attempt, 'image/png', 'not-a-hash', repeat('a', 32), 'test.' || repeat('0', 64)), 'valid checksum');
  -- Arbitrary bytes at the expected path with an unverifiable (multipart) eTag.
  insert into storage.objects (bucket_id, name, metadata)
  values ('assets', path2, pg_temp.meta(4096, 'image/webp', repeat('c', 32)) || '{"eTag": "\"abc-2\""}');
  perform pg_temp.rejects(format('select public.complete_visual_candidate(%L, %L, %L, 4096, 512, 288, %L, %L, %L)',
    c[2], attempt, 'image/webp', repeat('c', 64), repeat('c', 32),
    pg_temp.attest('generated', c[2], attempt, ws, path2, 'image/webp', 4096, 512, 288, repeat('c', 64), repeat('c', 32))),
    'can''t be verified');
  assert (select count(*) from public.visual_assets where id = any (c) and status = 'generating') = 2, 'nothing registered yet';

  -- The genuine, verified image completes.
  asset := public.complete_visual_candidate(c[1], attempt, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('a', 32),
    pg_temp.attest('generated', c[1], attempt, ws, path1, 'image/png', 2048, 512, 288, repeat('a', 64), repeat('a', 32)));
  assert (select status from public.visual_assets where id = c[1]) = 'generated', 'candidate generated';
  assert (select verified_at is not null and md5 = repeat('a', 32) and integrity_key_id = 'test'
            from public.assets where id = asset), 'asset verified';
  insert into shared values ('candidate2', c[2], path2), ('attempt', attempt, null);
end $$;

-- ── Another workspace can't complete anything here ─────────────────────────
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000b');
do $$
declare
  ws uuid := (select ws from ctx);
begin
  begin
    perform public.complete_asset_upload((select id from shared where name = 'pending_upload'), 'test.' || repeat('0', 64));
    raise exception 'expected cross-tenant upload completion to be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.complete_visual_candidate((select id from shared where name = 'candidate2'),
      (select id from shared where name = 'attempt'), 'image/webp', 4096, 512, 288, repeat('c', 64), repeat('c', 32),
      pg_temp.attest('generated', (select id from shared where name = 'candidate2'), (select id from shared where name = 'attempt'),
        ws, (select path from shared where name = 'candidate2'), 'image/webp', 4096, 512, 288, repeat('c', 64), repeat('c', 32)));
    raise exception 'expected cross-tenant candidate completion to be denied';
  exception when insufficient_privilege then null;
  end;
  assert (select count(*) from public.assets) = 0, 'other tenant sees no assets';
end $$;

-- ── Even privileged writers can't mark unverified assets ready ─────────────
reset role;
do $$
begin
  begin
    update public.assets set status = 'ready' where id = (select id from shared where name = 'pending_upload');
    raise exception 'expected the verification constraint to block it';
  exception when check_violation then null;
  end;
  -- Legacy rows without a registered checksum can't be completed.
  update public.assets set md5 = null where id = (select id from shared where name = 'pending_upload');
end $$;
set role authenticated;
select pg_temp.act_as('b0000000-0000-0000-0000-00000000000c');
select pg_temp.rejects(format('select public.complete_asset_upload(%L, %L)', (select id from shared where name = 'pending_upload'),
  'test.' || repeat('0', 64)), 'no registered checksum');

\echo 'asset integrity RLS tests passed'
