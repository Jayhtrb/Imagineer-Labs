import type { SupabaseClient } from "@supabase/supabase-js";
import { AssetError } from "@imagineer/video-renderer";
import { describe, expect, it } from "vitest";
import { libraryImageResolverFor } from "./worker";

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const ASSET = "33333333-3333-4333-8333-333333333333";
const SHA = "c".repeat(64);
const BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function fakeDb(
  asset: Record<string, unknown> | null,
  approved: boolean,
  downloadError: string | null = null,
) {
  const downloads: string[] = [];
  const db = {
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in"]) b[m] = () => b;
      b.maybeSingle = async () => {
        expect(table).toBe("assets");
        return { data: asset, error: null };
      };
      b.limit = async () => {
        expect(table).toBe("visual_assets");
        return { data: approved ? [{ id: "v" }] : [], error: null };
      };
      return b;
    },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          expect(bucket).toBe("assets");
          downloads.push(path);
          return downloadError
            ? { data: null, error: { message: downloadError } }
            : { data: new Blob([BYTES]), error: null };
        },
      }),
    },
  };
  return { db: db as unknown as SupabaseClient, downloads };
}

const ready = {
  workspace_id: WS,
  status: "ready",
  origin: "generated",
  sha256: SHA,
  storage_path: `${WS}/generated/x.png`,
  verified_at: "2026-12-02T00:00:00Z",
};
const ref = { libraryAssetId: ASSET, sha256: SHA };

describe("library image resolver (render worker)", () => {
  it("loads an approved, verified asset of the job's workspace from its recorded path", async () => {
    const { db, downloads } = fakeDb(ready, true);
    const bytes = await libraryImageResolverFor(db, WS)(ref);
    expect(new Uint8Array(bytes)).toEqual(BYTES);
    expect(downloads).toEqual([`${WS}/generated/x.png`]);
  });

  it("accepts uploads without a candidate (approved by the uploading member)", async () => {
    const { db } = fakeDb({ ...ready, origin: "upload" }, false);
    await expect(libraryImageResolverFor(db, WS)(ref)).resolves.toBeInstanceOf(Buffer);
  });

  it.each([
    ["is missing", null, true, /not available to this workspace/],
    [
      "belongs to another workspace",
      { ...ready, workspace_id: OTHER },
      true,
      /not available to this workspace/,
    ],
    ["is not ready", { ...ready, status: "pending" }, true, /not ready/],
    ["was never verified", { ...ready, verified_at: null }, true, /integrity verification/],
    [
      "has different bytes than pinned",
      { ...ready, sha256: "d".repeat(64) },
      true,
      /does not match/,
    ],
    ["is not approved", ready, false, /not been approved/],
  ])("fails permanently when the asset %s", async (_why, asset, approved, message) => {
    const { db, downloads } = fakeDb(asset, approved);
    const error = await libraryImageResolverFor(db, WS)(ref).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AssetError);
    expect(String((error as Error).message)).toMatch(message);
    expect(downloads).toEqual([]);
  });

  it("fails clearly when storage can't provide the bytes", async () => {
    const { db } = fakeDb(ready, true, "Object not found");
    await expect(libraryImageResolverFor(db, WS)(ref)).rejects.toThrow(/could not be read/);
  });
});
