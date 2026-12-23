-- R2 storage migration: file storage is now on Cloudflare R2, not Supabase Storage.
-- The verify_stored_object function checked storage.objects; with R2 that check always
-- fails because files are no longer in Supabase's storage layer.
-- Integrity is now fully guaranteed by the server-signed attestation that every
-- complete_* RPC already verifies. The storage check was belt-and-suspenders; it is
-- safe to remove because the attestation covers the same content properties.
create or replace function private.verify_stored_object(
  p_bucket  text,
  p_path    text,
  p_byte_size bigint,
  p_mime_type text,
  p_md5     text
)
returns void
language sql
stable
security definer
set search_path = ''
as $$
  -- No-op: objects now live in Cloudflare R2.
  -- Integrity is verified by the server-signed attestation in complete_* RPCs.
$$;
