import "server-only";

import { CapabilityError, type UsageRecord } from "@imagineer/production";
import { extractJson, type DirectorLLM, type DirectorMessage } from "@imagineer/director";
import { isProviderId, type ProviderId } from "@imagineer/providers";
import { z } from "zod";
import { apiHubLLM, listModelOptions } from "@/lib/director/service";
import type { DB } from "@/lib/video/service";
import { estimateUsageCost } from "./pricing";

export interface ResolvedLlm {
  llm: DirectorLLM;
  provider: ProviderId;
  model: string;
  label: string;
}

export interface PreferredModel {
  provider?: string | null;
  model?: string | null;
}

/**
 * Picks a healthy chat connection from the API Hub and returns a DirectorLLM
 * bound to it (usage is recorded by the API Hub inside complete()). An optional
 * capability-blueprint model binding is preferred when its connection is still
 * healthy; otherwise the first healthy connection is used.
 */
export async function resolveDirectorLlm(
  db: DB,
  workspaceId: string,
  preferred?: PreferredModel | null,
): Promise<ResolvedLlm> {
  const options = await listModelOptions(db, workspaceId);
  const usable = options.filter(
    (option) =>
      option.status === "healthy" && option.defaultModel && option.connectionId !== "mock",
  );
  let chosen = usable[0];
  if ((preferred?.provider || preferred?.model) && usable.length > 0) {
    const { data: connectionRows } = await db
      .from("api_credentials")
      .select("id, provider")
      .eq("workspace_id", workspaceId);
    const providerByConnection = new Map(
      (connectionRows ?? []).map((row) => [row.id, row.provider]),
    );
    const match = usable.find((option) => {
      const provider = providerByConnection.get(option.connectionId);
      const providerOk = !preferred?.provider || provider === preferred.provider;
      const modelOk = !preferred?.model || option.defaultModel === preferred.model;
      return providerOk && modelOk;
    });
    if (match) chosen = match;
  }
  if (!chosen?.defaultModel) {
    throw new CapabilityError(
      "No healthy chat model is connected in the API Hub. Connect a text-capable provider first.",
      false,
      "no_llm",
    );
  }
  const { data: connection, error } = await db
    .from("api_credentials")
    .select("id, label, provider")
    .eq("id", chosen.connectionId)
    .maybeSingle();
  if (error || !connection || !isProviderId(connection.provider)) {
    throw new CapabilityError(
      "The selected AI model connection is unavailable. Check the API Hub.",
      false,
      "no_llm",
    );
  }
  const llm = apiHubLLM(
    db,
    workspaceId,
    { id: connection.id, label: connection.label, provider: connection.provider },
    chosen.defaultModel,
    {},
  );
  return {
    llm,
    provider: connection.provider,
    model: chosen.defaultModel,
    label: connection.label,
  };
}

export interface ChatUsage {
  usage: UsageRecord[];
  costUsd: number | null;
  provider: string;
  model: string;
  llmLabel: string;
  attempts: number;
  inputTokens: number;
  outputTokens: number;
}

/** Runs a chat completion and records token usage + estimated cost. */
export async function completeChat(
  db: DB,
  workspaceId: string,
  request: {
    task: string;
    system: string;
    messages: DirectorMessage[];
    temperature?: number;
    maxTokens?: number;
    preferredModel?: PreferredModel | null;
  },
): Promise<{ text: string; usage: ChatUsage }> {
  const resolved = await resolveDirectorLlm(db, workspaceId, request.preferredModel);
  let completion;
  try {
    completion = await resolved.llm.complete(request);
  } catch (error) {
    throw new CapabilityError(
      error instanceof Error ? error.message : "The AI model request failed.",
      true,
      "llm_request_failed",
    );
  }
  const costUsd = await estimateUsageCost(db, {
    provider: resolved.provider,
    model: resolved.model,
    unit: "tokens",
    input: completion.inputTokens,
    output: completion.outputTokens,
  });
  const usage: UsageRecord[] = [
    {
      provider: resolved.provider,
      model: resolved.model,
      operation: request.task,
      unit: "tokens",
      input: completion.inputTokens,
      output: completion.outputTokens,
      costUsd,
    },
  ];
  return {
    text: completion.text,
    usage: {
      usage,
      costUsd,
      provider: resolved.provider,
      model: resolved.model,
      llmLabel: resolved.llm.label,
      attempts: 1,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
    },
  };
}

/**
 * Structured completion with one repair attempt. Returns the validated value
 * plus the combined usage of every model call made.
 */
export async function completeStructured<T>(
  db: DB,
  workspaceId: string,
  request: {
    task: string;
    system: string;
    prompt: string;
    schema: z.ZodType<T>;
    temperature?: number;
    maxTokens?: number;
    preferredModel?: PreferredModel | null;
  },
): Promise<{ value: T; usage: ChatUsage }> {
  const resolved = await resolveDirectorLlm(db, workspaceId, request.preferredModel);
  let inputTokens = 0;
  let outputTokens = 0;
  let attempts = 0;

  const call = async (messages: DirectorMessage[]) => {
    attempts += 1;
    try {
      const completion = await resolved.llm.complete({
        task: request.task,
        system: request.system,
        messages,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      });
      inputTokens += completion.inputTokens;
      outputTokens += completion.outputTokens;
      return completion.text;
    } catch (error) {
      throw new CapabilityError(
        error instanceof Error ? error.message : "The AI model request failed.",
        true,
        "llm_request_failed",
      );
    }
  };

  const messages: DirectorMessage[] = [{ role: "user", content: request.prompt }];
  let text = await call(messages);
  let parsed = parseWithSchema(text, request.schema);
  if (!parsed.ok) {
    const assistantText = text.slice(0, 20_000);
    text = await call([
      ...messages,
      { role: "assistant", content: assistantText },
      {
        role: "user",
        content: `Your answer did not match the required JSON format:\n${parsed.error}\nReturn the complete corrected JSON object only.`,
      },
    ]);
    parsed = parseWithSchema(text, request.schema);
  }
  if (!parsed.ok) {
    throw new CapabilityError(
      `The AI Director returned invalid output: ${parsed.error}`,
      true,
      "invalid_llm_output",
    );
  }

  const costUsd = await estimateUsageCost(db, {
    provider: resolved.provider,
    model: resolved.model,
    unit: "tokens",
    input: inputTokens,
    output: outputTokens,
  });
  const usage: UsageRecord[] = [
    {
      provider: resolved.provider,
      model: resolved.model,
      operation: request.task,
      unit: "tokens",
      input: inputTokens,
      output: outputTokens,
      costUsd,
    },
  ];
  return {
    value: parsed.value,
    usage: {
      usage,
      costUsd,
      provider: resolved.provider,
      model: resolved.model,
      llmLabel: resolved.llm.label,
      attempts,
      inputTokens,
      outputTokens,
    },
  };
}

function parseWithSchema<T>(
  text: string,
  schema: z.ZodType<T>,
): { ok: true; value: T } | { ok: false; error: string } {
  try {
    const value = schema.parse(extractJson(text));
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid JSON output." };
  }
}
