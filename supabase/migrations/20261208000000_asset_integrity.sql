-- ════════════════════════════════════════════════════════════════════════════
-- Imagineer Labs — Asset integrity hardening (Phase 5.5, Increment 1.1)
--
-- An asset becomes "ready" only when BOTH hold:
--
--  1. Storage proves the bytes. The stored object must exist and carry
--     server-measured metadata: `size` and `contentLength` equal to the
--     registered byte size, and a single-part `eTag` equal to the registered
--     MD5 of the content. `mimetype` must also match, but it comes from the
--     uploader's Content-Type header, so it is a consistency check, not proof.
--     Missing, malformed or multipart (unverifiable) metadata is rejected.
--
--  2. The trusted server vouches for the content. After reading the stored
--     bytes back and validating them (real format from magic bytes, header
--     dimensions, size), the web server signs an attestation (HMAC-SHA256)
--     over every registered field with a key only it and the database hold.
--     A direct RPC caller can't produce one, so fabricated metadata — a
--     spoofed MIME type, wrong dimensions or hash, or an arbitrary file at an
--     expected path — never becomes ready.
--
-- Keys: private.asset_integrity_keys (no client access; set by an operator,
-- see docs/VISUAL_ASSETS.md). The server signs with the first entry of
-- ASSET_INTEGRITY_KEYS; older key ids stay valid for verification.
-- ════════════════════════════════════════════════════════════════════════════

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table private.asset_integrity_keys (
  key_id text primary key check (key_id ~ '^[A-Za-z0-9_-]{1,32}$'),
  secret bytea not null check (octet_length(secret) = 32),
  created_at timestamptz not null default now()
);
revoke all on private.asset_integrity_keys from public, anon, authenticated;

-- ─── Integrity columns ──────────────────────────────────────────────────────
alter table public.assets
  add column md5 text check (md5 ~ '^[0-9a-f]{32}$'),
  add column integrity_key_id text check (integrity_key_id ~ '^[A-Za-z0-9_-]{1,32}$'),
  add column verified_at timestamptz;

-- Fail closed for anything registered before this migration: it was never
-- verified, so it is not ready (and candidates using it can't be approved).
update public.assets set status = 'pending' where status = 'ready';

alter table public.assets
  add constraint assets_ready_requires_verification check (
    status <> 'ready' or (md5 is not null and verified_at is not null and integrity_key_id is not null)
  );

-- ─── Canonical attestation payload ──────────────────────────────────────────
-- Must match apps/web/src/lib/visual-assets/integrity.ts byte for byte
-- (a fixed test vector in both test suites keeps them identical).
create or replace function private.asset_attestation_payload(
  p_kind text,
  p_subject_id uuid,
  p_attempt_id uuid,
  p_workspace_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_byte_size bigint,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_md5 text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select concat_ws(E'\n',
    'imagineer-asset-integrity-v1', p_kind, p_subject_id::text, coalesce(p_attempt_id::text, '-'),
    p_workspace_id::text, p_storage_path, p_mime_type, p_byte_size::text, p_width::text, p_height::text,
    p_sha256, p_md5);
$$;

-- Returns the key id that signed the payload, or raises.
create or replace function private.verify_asset_attestation(p_payload text, p_attestation text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key_id text;
  signature text;
  secret bytea;
begin
  if p_attestation is null or p_attestation !~ '^[A-Za-z0-9_-]{1,32}\.[0-9a-f]{64}$' then
    raise exception 'Missing or malformed integrity attestation' using errcode = '22023';
  end if;
  v_key_id := split_part(p_attestation, '.', 1);
  signature := split_part(p_attestation, '.', 2);
  select k.secret into secret from private.asset_integrity_keys k where k.key_id = v_key_id;
  if secret is null then
    raise exception 'Unknown integrity key' using errcode = '22023';
  end if;
  if encode(extensions.hmac(convert_to(p_payload, 'UTF8'), secret, 'sha256'), 'hex') <> signature then
    raise exception 'Integrity attestation does not match the registered file' using errcode = '22023';
  end if;
  return v_key_id;
end;
$$;

-- Checks the stored object's server-side metadata against registered values.
-- Fails closed: every required field must be present and well-formed.
create or replace function private.verify_stored_object(
  p_bucket text,
  p_path text,
  p_byte_size bigint,
  p_mime_type text,
  p_md5 text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  meta jsonb;
  etag text;
begin
  select o.metadata into meta from storage.objects o where o.bucket_id = p_bucket and o.name = p_path;
  if not found then
    raise exception 'The file has not been stored' using errcode = '22023';
  end if;
  if meta is null or jsonb_typeof(meta) <> 'object'
     or not (meta ? 'size' and meta ? 'mimetype' and meta ? 'eTag') then
    raise exception 'The stored file has no verifiable metadata' using errcode = '22023';
  end if;
  if jsonb_typeof(meta->'size') <> 'number' or (meta->>'size')::numeric <> p_byte_size then
    raise exception 'The stored file size does not match the registered size' using errcode = '22023';
  end if;
  if meta ? 'contentLength' and (jsonb_typeof(meta->'contentLength') <> 'number'
     or (meta->>'contentLength')::numeric <> p_byte_size) then
    raise exception 'The stored file length does not match the registered size' using errcode = '22023';
  end if;
  if lower(split_part(meta->>'mimetype', ';', 1)) <> p_mime_type then
    raise exception 'The stored file type does not match the registered type' using errcode = '22023';
  end if;
  -- Single-part uploads: eTag is the quoted hex MD5 of the content. Multipart
  -- eTags ("…-N") don't identify the content and are rejected as unverifiable.
  etag := lower(trim(both '"' from meta->>'eTag'));
  if etag !~ '^[0-9a-f]{32}$' then
    raise exception 'The stored file''s checksum can''t be verified' using errcode = '22023';
  end if;
  if etag <> p_md5 then
    raise exception 'The stored file''s content does not match the registered checksum' using errcode = '22023';
  end if;
end;
$$;

revoke all on function
  private.asset_attestation_payload(text, uuid, uuid, uuid, text, text, bigint, integer, integer, text, text),
  private.verify_asset_attestation(text, text),
  private.verify_stored_object(text, text, bigint, text, text)
from public, anon, authenticated;

-- ─── Uploads ────────────────────────────────────────────────────────────────
drop function public.create_asset_upload(uuid, uuid, text, text, bigint, integer, integer, text);
drop function public.complete_asset_upload(uuid);

create or replace function public.create_asset_upload(
  p_workspace_id uuid,
  p_project_id uuid,
  p_name text,
  p_mime_type text,
  p_byte_size bigint,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_md5 text
)
returns table (id uuid, storage_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid := gen_random_uuid();
  path text;
begin
  perform private.require_workspace_role(p_workspace_id, 'member');
  if private.image_extension(p_mime_type) is null then
    raise exception 'Only PNG, JPEG and WebP images are accepted' using errcode = '22023';
  end if;
  path := p_workspace_id || '/uploads/' || new_id || '.' || private.image_extension(p_mime_type);
  insert into public.assets (id, workspace_id, project_id, origin, status, name, storage_path, mime_type,
    byte_size, width, height, sha256, md5)
  values (new_id, p_workspace_id, p_project_id, 'upload', 'pending', left(p_name, 200), path, p_mime_type,
    p_byte_size, p_width, p_height, p_sha256, p_md5);
  return query select new_id, path;
end;
$$;

-- Ready only with verified Storage metadata AND a valid server attestation.
create or replace function public.complete_asset_upload(p_asset_id uuid, p_attestation text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.assets;
  signer text;
begin
  select * into a from public.assets where assets.id = p_asset_id for update;
  if a.id is null then
    raise exception 'Asset not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(a.workspace_id, 'member');
  if a.status <> 'pending' or a.origin <> 'upload' then
    return false;
  end if;
  if a.md5 is null then
    raise exception 'This upload has no registered checksum; upload it again' using errcode = '22023';
  end if;
  perform private.verify_stored_object('assets', a.storage_path, a.byte_size, a.mime_type, a.md5);
  signer := private.verify_asset_attestation(
    private.asset_attestation_payload('upload', a.id, null, a.workspace_id, a.storage_path, a.mime_type,
      a.byte_size, a.width, a.height, a.sha256, a.md5),
    p_attestation);
  update public.assets
     set status = 'ready', verified_at = now(), integrity_key_id = signer
   where assets.id = p_asset_id;
  return true;
end;
$$;

-- ─── Generated candidates ───────────────────────────────────────────────────
drop function public.complete_visual_candidate(uuid, uuid, text, bigint, integer, integer, text, jsonb, jsonb);

create or replace function public.complete_visual_candidate(
  p_visual_asset_id uuid,
  p_attempt_id uuid,
  p_mime_type text,
  p_byte_size bigint,
  p_width integer,
  p_height integer,
  p_sha256 text,
  p_md5 text,
  p_attestation text,
  p_provenance jsonb default '{}',
  p_licence jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.visual_assets;
  path text;
  signer text;
  new_asset uuid;
begin
  select * into v from public.visual_assets where id = p_visual_asset_id for update;
  if v.id is null then
    raise exception 'Candidate not found' using errcode = 'P0002';
  end if;
  perform private.require_workspace_role(v.workspace_id, 'member');
  if v.status <> 'generating' or v.current_attempt_id is distinct from p_attempt_id then
    raise exception 'This candidate is not waiting for that generation' using errcode = '22023';
  end if;
  if private.image_extension(p_mime_type) is null then
    raise exception 'Only PNG, JPEG and WebP images are accepted' using errcode = '22023';
  end if;
  if p_md5 is null or p_md5 !~ '^[0-9a-f]{32}$' or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'A valid checksum is required' using errcode = '22023';
  end if;
  path := v.workspace_id || '/generated/' || v.id || '.' || private.image_extension(p_mime_type);
  perform private.verify_stored_object('assets', path, p_byte_size, p_mime_type, p_md5);
  signer := private.verify_asset_attestation(
    private.asset_attestation_payload('generated', v.id, p_attempt_id, v.workspace_id, path, p_mime_type,
      p_byte_size, p_width, p_height, p_sha256, p_md5),
    p_attestation);

  insert into public.assets (workspace_id, project_id, origin, status, name, storage_path, mime_type, byte_size,
    width, height, sha256, md5, verified_at, integrity_key_id)
  values (v.workspace_id, v.project_id, 'generated', 'ready', left('Generated: ' || v.prompt, 200), path,
    p_mime_type, p_byte_size, p_width, p_height, p_sha256, p_md5, now(), signer)
  returning id into new_asset;

  perform set_config('imagineer.visual_note', 'Image generated (verified)', true);
  update public.visual_assets
     set status = 'generated', asset_id = new_asset, provenance = coalesce(p_provenance, '{}'), licence = p_licence
   where id = v.id;
  perform set_config('imagineer.visual_note', '', true);
  return new_asset;
end;
$$;

revoke execute on function
  public.create_asset_upload(uuid, uuid, text, text, bigint, integer, integer, text, text),
  public.complete_asset_upload(uuid, text),
  public.complete_visual_candidate(uuid, uuid, text, bigint, integer, integer, text, text, text, jsonb, jsonb)
from public, anon;
grant execute on function
  public.create_asset_upload(uuid, uuid, text, text, bigint, integer, integer, text, text),
  public.complete_asset_upload(uuid, text),
  public.complete_visual_candidate(uuid, uuid, text, bigint, integer, integer, text, text, text, jsonb, jsonb)
to authenticated;
