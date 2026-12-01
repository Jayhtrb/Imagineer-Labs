"use server";

import "server-only";

import { hasRoleAtLeast, type WorkspaceRole } from "@imagineer/shared";
import { revalidatePath } from "next/cache";
import {
  budgetSchema,
  createConnectionSchema,
  credentialIdSchema,
  replaceKeySchema,
} from "@/lib/api-hub/schemas";
import {
  ApiHubError,
  createConnection,
  removeConnection,
  replaceConnectionKey,
  testConnection,
  updateSettings,
} from "@/lib/api-hub/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";

/**
 * API Hub mutations. Each action re-authenticates, validates its input and
 * relies on RLS / RPC role checks as the authorization boundary. Return values
 * never contain key material.
 */

export interface ActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  /** Changes on every completed submission so clients can react to success. */
  nonce?: number;
}

const PATH = "/api-hub";

async function requireWorkspace(minimumRole: WorkspaceRole) {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!viewer.user || !workspace) {
    throw new ApiHubError("Sign in to manage API connections.", "forbidden");
  }
  if (!hasRoleAtLeast(workspace.role, minimumRole)) {
    throw new ApiHubError(
      minimumRole === "admin"
        ? "Only workspace admins can manage API keys."
        : "You don't have permission to use API connections.",
      "forbidden",
    );
  }
  return workspace;
}

function failure(error: unknown): ActionState {
  if (error instanceof ApiHubError) return { ok: false, error: error.message, nonce: Date.now() };
  console.error("[api-hub] unexpected error", error instanceof Error ? error.name : "unknown");
  return { ok: false, error: "Something went wrong. Please try again.", nonce: Date.now() };
}

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

export async function createConnectionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const workspace = await requireWorkspace("admin");
    const parsed = createConnectionSchema.safeParse({
      workspaceId: workspace.id, // never trust a client-supplied workspace
      provider: field(formData, "provider"),
      label: field(formData, "label"),
      apiKey: field(formData, "apiKey"),
      baseUrl: field(formData, "baseUrl"),
    });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    const db = await createClient();
    const credentialId = await createConnection(db, parsed.data);

    let message = "Connection saved.";
    if (formData.get("testAfterSave") === "on") {
      const outcome = await testConnection(db, credentialId);
      message =
        outcome.status === "healthy"
          ? `Connection saved. ${outcome.message}`
          : `Connection saved, but the test failed: ${outcome.message}`;
    }

    revalidatePath(PATH);
    return { ok: true, message, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function replaceKeyAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await requireWorkspace("admin");
    const parsed = replaceKeySchema.safeParse({
      credentialId: field(formData, "credentialId"),
      apiKey: field(formData, "apiKey"),
    });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    const db = await createClient();
    await replaceConnectionKey(db, parsed.data);
    const outcome = await testConnection(db, parsed.data.credentialId);

    revalidatePath(PATH);
    return {
      ok: true,
      message:
        outcome.status === "healthy"
          ? `Key replaced. ${outcome.message}`
          : `Key replaced, but the test failed: ${outcome.message}`,
      nonce: Date.now(),
    };
  } catch (error) {
    return failure(error);
  }
}

export async function testConnectionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await requireWorkspace("member");
    const parsed = credentialIdSchema.safeParse({ credentialId: field(formData, "credentialId") });
    if (!parsed.success) return { ok: false, error: "Unknown connection.", nonce: Date.now() };

    const outcome = await testConnection(await createClient(), parsed.data.credentialId);
    revalidatePath(PATH);
    return outcome.status === "healthy"
      ? { ok: true, message: outcome.message, nonce: Date.now() }
      : { ok: false, error: outcome.message, nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function removeConnectionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    await requireWorkspace("admin");
    const parsed = credentialIdSchema.safeParse({ credentialId: field(formData, "credentialId") });
    if (!parsed.success) return { ok: false, error: "Unknown connection.", nonce: Date.now() };

    await removeConnection(await createClient(), parsed.data.credentialId);
    revalidatePath(PATH);
    return { ok: true, message: "Connection removed and its key deleted.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}

export async function updateBudgetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const workspace = await requireWorkspace("admin");
    const parsed = budgetSchema.safeParse({
      workspaceId: workspace.id,
      monthlyBudgetUsd: field(formData, "monthlyBudgetUsd"),
      alertThresholdPct: field(formData, "alertThresholdPct") || "80",
    });
    if (!parsed.success)
      return { ok: false, error: parsed.error.issues[0]?.message, nonce: Date.now() };

    await updateSettings(await createClient(), workspace.id, {
      monthlyBudgetUsd: parsed.data.monthlyBudgetUsd,
      alertThresholdPct: parsed.data.alertThresholdPct,
    });
    revalidatePath(PATH);
    return { ok: true, message: "Budget saved.", nonce: Date.now() };
  } catch (error) {
    return failure(error);
  }
}
