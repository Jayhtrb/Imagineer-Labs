"use server";

import { revalidatePath } from "next/cache";
import { hasRoleAtLeast } from "@imagineer/shared";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  deleteMediaItems,
  formatMediaBytes,
  type MediaCleanupTarget,
  type MediaDeleteResult,
} from "./service";

export interface DeleteMediaActionResult {
  ok: boolean;
  error?: string;
  message?: string;
  deleted?: number;
  freedBytes?: number;
  failed?: MediaDeleteResult["failed"];
}

/**
 * Admin-only cleanup of generated videos / studio clips / preview frames.
 * Authentication, workspace admin role and admin DELETE RLS policies are all
 * enforced server-side; the client only supplies the selected job targets.
 */
export async function deleteMediaItemsAction(
  targets: MediaCleanupTarget[],
): Promise<DeleteMediaActionResult> {
  try {
    const viewer = await getViewerContext();
    const workspace = viewer.activeWorkspace;
    if (!viewer.user || !workspace) {
      return { ok: false, error: "Sign in to manage workspace media." };
    }
    if (!hasRoleAtLeast(workspace.role, "admin")) {
      return { ok: false, error: "Only workspace owners and admins can delete stored media." };
    }
    if (!Array.isArray(targets) || targets.length === 0) {
      return { ok: false, error: "Select at least one item to delete." };
    }
    if (targets.length > 100) {
      return { ok: false, error: "Delete up to 100 items at a time." };
    }
    const db = await createClient();
    const result = await deleteMediaItems(db, { workspaceId: workspace.id, targets });
    for (const path of ["/renders", "/cinematic", "/productions", "/studio/browser", "/projects"]) {
      revalidatePath(path);
    }
    if (result.deleted === 0) {
      return {
        ok: false,
        error:
          result.failed[0]?.error ?? "Nothing could be deleted. Check that the items still exist.",
        failed: result.failed,
      };
    }
    const freed = formatMediaBytes(result.freedBytes);
    if (result.failed.length > 0) {
      return {
        ok: true,
        deleted: result.deleted,
        freedBytes: result.freedBytes,
        failed: result.failed,
        message: `Deleted ${result.deleted} item${result.deleted === 1 ? "" : "s"} and freed ${freed}. ${result.failed.length} item${result.failed.length === 1 ? "" : "s"} could not be deleted: ${result.failed[0]?.error ?? "unknown error"}`,
      };
    }
    return {
      ok: true,
      deleted: result.deleted,
      freedBytes: result.freedBytes,
      message: `Deleted ${result.deleted} item${result.deleted === 1 ? "" : "s"} and freed ${freed}.`,
    };
  } catch (error) {
    console.error("[media] delete failed", error instanceof Error ? error.name : "unknown");
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not delete the selected media.",
    };
  }
}
