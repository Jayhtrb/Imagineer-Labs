import "server-only";

import {
  addConcepts,
  applyVariation,
  briefSchema,
  buildComposition,
  creativeDocumentSchema,
  DirectorError,
  ensureCast,
  fitStoryboardToDuration,
  generateConcepts,
  generateStoryboard,
  generateVariations,
  MockDirectorLLM,
  newDocument,
  regenerateHook,
  regenerateNarration,
  regenerateScene,
  replaceHook,
  replaceNarration,
  replaceScene,
  reviewDocument,
  selectedConcept,
  selectHook,
  setCastVoice,
  setStoryboard,
  type Attempt,
  type Brief,
  type CastMember,
  type CreativeDocument,
  type DirectorLLM,
  type PlatformId,
  type StoryboardScene,
} from "@imagineer/director";
import {
  getAdapter,
  PROVIDERS,
  providersWithCapability,
  type ProviderId,
} from "@imagineer/providers";
import { z } from "zod";
import { recordUsage, unlockConnection, type Deps as ApiHubDeps } from "@/lib/api-hub/service";
import { createCompositionFromSpec, createProject, type DB } from "@/lib/video/service";
import { createSegment, generateSegment, placeSegmentOnTimeline } from "@/lib/voice/service";

/**
 * AI Director integration: model chain from the API Hub (with fallback and
 * usage tracking), immutable version history, and approve-and-build through
 * the existing Video and Voice engines. The Director never renders.
 */

export const MOCK_MODEL_CONNECTION = "mock";
export type Deps = ApiHubDeps;

export class DirectorServiceError extends Error {
  constructor(
    message: string,
    readonly code: "forbidden" | "not_found" | "conflict" | "invalid" | "models" | "unknown",
  ) {
    super(message);
    this.name = "DirectorServiceError";
  }
}

export function isMockDirectorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DIRECTOR_MOCK_PROVIDER === "true") return true;
  if (env.DIRECTOR_MOCK_PROVIDER === "false") return false;
  return env.NODE_ENV !== "production";
}

function fromDbError(error: { code?: string; message?: string } | null): DirectorServiceError {
  switch (error?.code) {
    case "42501":
      return new DirectorServiceError(
        "You don't have permission to do that in this workspace.",
        "forbidden",
      );
    case "P0002":
    case "PGRST116":
      return new DirectorServiceError("That session no longer exists.", "not_found");
    case "40001":
      return new DirectorServiceError(
        "This session changed in another tab or by a teammate. Reload to see the latest version.",
        "conflict",
      );
    case "22023":
      return new DirectorServiceError(
        error.message?.slice(0, 120) || "That isn't allowed.",
        "invalid",
      );
    default:
      return new DirectorServiceError("Something went wrong. Please try again.", "unknown");
  }
}

// ─── Models (API Hub) ──────────────────────────────────────────────────────

const LLM_PROVIDERS: ProviderId[] = providersWithCapability("llm").map((p) => p.id);
const NON_CHAT =
  /embed|whisper|tts|speech|dall-?e|image|moderation|audio|realtime|transcribe|guard|rerank|search|vision-preview|computer-use/i;
const PREFERRED = [
  /gpt-4\.1-mini|gpt-4o-mini|gpt-5-mini/i,
  /claude-.*(sonnet|haiku)/i,
  /gemini-.*flash/i,
  /deepseek-chat/i,
  /llama-3\.[13].*70b|llama-3.*8b/i,
  /qwen|mistral|mixtral/i,
];

/** Picks a sensible chat model from a connection's discovered models. */
export function pickDefaultModel(modelIds: readonly string[]): string | null {
  const chat = modelIds.filter((id) => !NON_CHAT.test(id));
  for (const pattern of PREFERRED) {
    const match = chat.find((id) => pattern.test(id));
    if (match) return match;
  }
  return chat[0] ?? null;
}

export const modelChainSchema = z
  .array(
    z.object({
      connectionId: z.union([z.literal(MOCK_MODEL_CONNECTION), z.uuid()]),
      model: z.string().trim().min(1).max(200),
    }),
  )
  .max(5);
export type ModelChain = z.infer<typeof modelChainSchema>;

export interface ModelOption {
  connectionId: string;
  label: string;
  providerName: string;
  status: string;
  models: string[];
  defaultModel: string | null;
}

export async function listModelOptions(db: DB, workspaceId: string): Promise<ModelOption[]> {
  const [{ data: connections }, { data: models }] = await Promise.all([
    db
      .from("api_credentials")
      .select("id, label, provider, status")
      .eq("workspace_id", workspaceId)
      .in("provider", LLM_PROVIDERS)
      .order("created_at"),
    db
      .from("api_credential_models")
      .select("credential_id, model_id")
      .eq("workspace_id", workspaceId)
      .limit(5000),
  ]);
  const options: ModelOption[] = (connections ?? []).map((c) => {
    const ids = (models ?? [])
      .filter((m) => m.credential_id === c.id)
      .map((m) => m.model_id)
      .filter((id) => !NON_CHAT.test(id));
    return {
      connectionId: c.id,
      label: c.label,
      providerName: PROVIDERS[c.provider].name,
      status: c.status,
      models: ids,
      defaultModel: pickDefaultModel(ids),
    };
  });
  if (isMockDirectorEnabled()) {
    options.push({
      connectionId: MOCK_MODEL_CONNECTION,
      label: "Offline director",
      providerName: "Mock (free, no API calls)",
      status: "healthy",
      models: ["mock-director-1"],
      defaultModel: "mock-director-1",
    });
  }
  return options;
}

export async function getDirectorSettings(
  db: DB,
  workspaceId: string,
): Promise<{ modelChain: ModelChain; temperature: number | null }> {
  const { data } = await db
    .from("director_settings")
    .select("model_chain, temperature")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  return {
    modelChain: modelChainSchema.safeParse(data?.model_chain).data ?? [],
    temperature: data?.temperature == null ? null : Number(data.temperature),
  };
}

export async function saveDirectorSettings(
  db: DB,
  workspaceId: string,
  settings: { modelChain: ModelChain; temperature: number | null },
): Promise<void> {
  const { error } = await db.from("director_settings").upsert(
    {
      workspace_id: workspaceId,
      model_chain: settings.modelChain,
      temperature: settings.temperature,
    },
    { onConflict: "workspace_id" },
  );
  if (error) throw fromDbError(error);
}

/** Usage label: Director tasks are "director.<task>"; other features pass a dotted name ("code.assist"). */
const usageOperation = (task: string) => (task.includes(".") ? task : `director.${task}`);

/** An API Hub connection as a Director model: decrypts per call, records usage per attempt. */
export function apiHubLLM(
  db: DB,
  workspaceId: string,
  connection: { id: string; label: string; provider: ProviderId },
  model: string,
  deps: Deps,
): DirectorLLM {
  return {
    id: `${connection.id}:${model}`,
    label: `${connection.label} · ${model}`,
    async complete(request) {
      const adapter = getAdapter(connection.provider);
      if (!adapter.chat)
        throw new Error(`${PROVIDERS[connection.provider].name} can't generate text.`);
      const started = performance.now();
      try {
        const unlocked = await unlockConnection(db, connection.id, deps);
        const result = await adapter.chat(
          {
            apiKey: unlocked.apiKey,
            baseUrl: unlocked.baseUrl,
            fetch: deps.fetch,
            // Long-form storyboards request up to ~12k output tokens; the
            // default 120s provider timeout is too tight for a single large
            // structured planning/revision call, so allow more time when a
            // large output budget is requested.
            ...(request.maxTokens != null && request.maxTokens >= 8000
              ? { timeoutMs: 300_000 }
              : {}),
          },
          {
            model,
            system: request.system,
            messages: request.messages,
            temperature: request.temperature,
            maxTokens: request.maxTokens,
            json: true,
          },
        );
        await recordUsage(db, {
          workspaceId,
          credentialId: connection.id,
          provider: connection.provider,
          model,
          operation: usageOperation(request.task),
          succeeded: true,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          latencyMs: Math.round(performance.now() - started),
        }).catch(() => {});
        return result;
      } catch (error) {
        await recordUsage(db, {
          workspaceId,
          credentialId: connection.id,
          provider: connection.provider,
          model,
          operation: usageOperation(request.task),
          succeeded: false,
          latencyMs: Math.round(performance.now() - started),
        }).catch(() => {});
        throw error instanceof Error
          ? new Error(error.message.slice(0, 160))
          : new Error("Model call failed.");
      }
    },
  };
}

/**
 * The ordered list of models to try. Uses the workspace's configured chain;
 * otherwise every LLM connection with a usable model, then (in development)
 * the offline director.
 */
export async function buildModelChain(
  db: DB,
  workspaceId: string,
  deps: Deps = {},
  chainOptions: {
    /** Offline model for the chain's "mock" slot (defaults to the offline director). */
    mock?: () => DirectorLLM;
  } = {},
): Promise<DirectorLLM[]> {
  const [settings, options, { data: connections }] = await Promise.all([
    getDirectorSettings(db, workspaceId),
    listModelOptions(db, workspaceId),
    db
      .from("api_credentials")
      .select("id, label, provider")
      .eq("workspace_id", workspaceId)
      .in("provider", LLM_PROVIDERS),
  ]);
  const byId = new Map((connections ?? []).map((c) => [c.id, c]));
  const chain: ModelChain = settings.modelChain.length
    ? settings.modelChain
    : options.flatMap((o) =>
        o.defaultModel && o.status !== "invalid_key"
          ? [{ connectionId: o.connectionId, model: o.defaultModel }]
          : [],
      );

  return chain.flatMap((entry): DirectorLLM[] => {
    if (entry.connectionId === MOCK_MODEL_CONNECTION)
      return isMockDirectorEnabled() ? [chainOptions.mock?.() ?? new MockDirectorLLM()] : [];
    const connection = byId.get(entry.connectionId);
    return connection ? [apiHubLLM(db, workspaceId, connection, entry.model, deps)] : [];
  });
}

// ─── Sessions & versions ───────────────────────────────────────────────────

export interface SessionSummary {
  id: string;
  title: string;
  status: "draft" | "approved" | "archived";
  projectId: string;
  projectName: string | null;
  compositionId: string | null;
  updatedAt: string;
}

export async function listSessions(db: DB, workspaceId: string): Promise<SessionSummary[]> {
  const { data, error } = await db
    .from("director_sessions")
    .select("id, title, status, project_id, composition_id, updated_at, projects(name)")
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .limit(50);
  if (error) throw fromDbError(error);
  return data.map((s) => ({
    id: s.id,
    title: s.title,
    status: s.status,
    projectId: s.project_id,
    projectName: (s.projects as unknown as { name: string } | null)?.name ?? null,
    compositionId: s.composition_id,
    updatedAt: s.updated_at,
  }));
}

export async function createSession(
  db: DB,
  workspaceId: string,
  input: { brief: Brief; projectId?: string; projectName?: string; title: string },
): Promise<string> {
  const brief = briefSchema.parse(input.brief);
  const projectId =
    input.projectId ??
    (await createProject(db, { workspaceId, name: input.projectName || input.title }));
  const { data, error } = await db
    .from("director_sessions")
    .insert({ workspace_id: workspaceId, project_id: projectId, title: input.title })
    .select("id")
    .single();
  if (error) throw fromDbError(error);
  await appendVersion(db, data.id, null, "brief", "Brief created", newDocument(brief));
  return data.id;
}

export interface VersionSummary {
  id: string;
  number: number;
  kind: string;
  summary: string;
  generatedBy: string | null;
  createdAt: string;
}

export interface LoadedSession {
  session: SessionSummary & {
    workspaceId: string;
    currentVersionId: string | null;
    approvedVersionId: string | null;
  };
  current: { id: string; number: number; document: CreativeDocument } | null;
  versions: VersionSummary[];
}

export async function loadSession(db: DB, sessionId: string): Promise<LoadedSession | null> {
  const { data: s, error } = await db
    .from("director_sessions")
    .select(
      "id, workspace_id, title, status, project_id, composition_id, updated_at, current_version_id, approved_version_id, projects(name)",
    )
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw fromDbError(error);
  if (!s) return null;
  const { data: versions } = await db
    .from("director_versions")
    .select("id, version_number, kind, summary, generated_by, created_at")
    .eq("session_id", sessionId)
    .order("version_number", { ascending: false })
    .limit(200);
  let current: LoadedSession["current"] = null;
  if (s.current_version_id) {
    const { data: v } = await db
      .from("director_versions")
      .select("id, version_number, document")
      .eq("id", s.current_version_id)
      .maybeSingle();
    const parsed = creativeDocumentSchema.safeParse(v?.document);
    if (v && parsed.success)
      current = { id: v.id, number: v.version_number, document: parsed.data };
  }
  return {
    session: {
      id: s.id,
      workspaceId: s.workspace_id,
      title: s.title,
      status: s.status,
      projectId: s.project_id,
      projectName: (s.projects as unknown as { name: string } | null)?.name ?? null,
      compositionId: s.composition_id,
      updatedAt: s.updated_at,
      currentVersionId: s.current_version_id,
      approvedVersionId: s.approved_version_id,
    },
    current,
    versions: (versions ?? []).map((v) => ({
      id: v.id,
      number: v.version_number,
      kind: v.kind,
      summary: v.summary,
      generatedBy: v.generated_by,
      createdAt: v.created_at,
    })),
  };
}

async function appendVersion(
  db: DB,
  sessionId: string,
  parentId: string | null,
  kind: string,
  summary: string,
  document: CreativeDocument,
  generatedBy?: string,
): Promise<{ id: string; number: number }> {
  const doc = creativeDocumentSchema.parse(document);
  const { data, error } = await db.rpc("append_director_version", {
    p_session_id: sessionId,
    p_parent_version_id: parentId as string,
    p_kind: kind,
    p_summary: summary,
    p_document: doc as unknown as never,
    p_generated_by: generatedBy,
  });
  if (error) throw fromDbError(error);
  const row = data?.[0];
  if (!row) throw new DirectorServiceError("Could not save the new version.", "unknown");
  return { id: row.id, number: row.version_number };
}

// ─── Operations ────────────────────────────────────────────────────────────

export type DirectorOperation =
  | { type: "generate_concepts" }
  | { type: "select_hook"; conceptId: string; hookId: string }
  | { type: "edit_hook"; conceptId: string; hookId: string; text: string }
  | { type: "regenerate_hook"; conceptId: string; hookId: string; instruction?: string }
  | { type: "generate_variations"; platforms: PlatformId[] }
  | { type: "apply_variation"; variationId: string }
  | { type: "generate_storyboard" }
  | { type: "update_scene"; scene: StoryboardScene }
  | { type: "regenerate_scene"; sceneId: string; instruction?: string }
  | { type: "regenerate_narration"; sceneId: string; instruction?: string }
  | { type: "update_brief"; brief: Brief; refit: boolean }
  | { type: "fit_duration" }
  | { type: "set_voice"; speaker: string; voice: CastMember["voice"] }
  | { type: "restore"; versionId: string };

export interface OperationOutcome {
  version: { id: string; number: number };
  summary: string;
  /** Present when a model ran: which one, and which failed before it. */
  model?: { llm: string; attempts: Attempt[] };
}

const variantOf = (doc: CreativeDocument) =>
  doc.concepts.length + (doc.storyboard?.scenes.length ?? 0) + (Date.now() % 997);

/**
 * Applies one operation to the session's current document and appends the
 * result as a new version. `expectedVersionId` guards against stale edits.
 */
export async function runOperation(
  db: DB,
  sessionId: string,
  expectedVersionId: string,
  op: DirectorOperation,
  deps: Deps = {},
): Promise<OperationOutcome> {
  const loaded = await loadSession(db, sessionId);
  if (!loaded?.current)
    throw new DirectorServiceError("That session no longer exists.", "not_found");
  if (loaded.current.id !== expectedVersionId) {
    throw new DirectorServiceError(
      "This session changed in another tab or by a teammate. Reload to see the latest version.",
      "conflict",
    );
  }
  const doc = loaded.current.document;
  const workspaceId = loaded.session.workspaceId;
  const llms = () => buildModelChain(db, workspaceId, deps);
  const temperature = (await getDirectorSettings(db, workspaceId)).temperature ?? undefined;
  const scene = (id: string) => {
    const s = doc.storyboard?.scenes.find((x) => x.id === id);
    if (!s) throw new DirectorServiceError("Unknown scene.", "invalid");
    return s;
  };
  const needConcept = () => {
    const sel = selectedConcept(doc);
    if (!sel) throw new DirectorServiceError("Generate and choose a concept first.", "invalid");
    return sel;
  };

  let next: CreativeDocument;
  let kind: string = op.type;
  let summary: string;
  let model: OperationOutcome["model"];

  try {
    switch (op.type) {
      case "generate_concepts": {
        const r = await generateConcepts(await llms(), doc.brief, doc.concepts, {
          temperature,
          variant: variantOf(doc),
        });
        next = addConcepts(doc, r.concepts);
        summary = `Generated ${r.concepts.length} concepts`;
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "select_hook":
        next = selectHook(doc, op.conceptId, op.hookId);
        summary = `Chose hook ${op.hookId} of concept ${op.conceptId}`;
        break;
      case "edit_hook": {
        const concept = doc.concepts.find((c) => c.id === op.conceptId);
        const hook = concept?.hooks.find((h) => h.id === op.hookId);
        if (!hook) throw new DirectorServiceError("Unknown hook.", "invalid");
        next = replaceHook(doc, op.conceptId, { ...hook, text: op.text });
        summary = "Edited a hook";
        break;
      }
      case "regenerate_hook": {
        const concept = doc.concepts.find((c) => c.id === op.conceptId);
        if (!concept) throw new DirectorServiceError("Unknown concept.", "invalid");
        const r = await regenerateHook(
          await llms(),
          doc.brief,
          concept,
          op.hookId,
          op.instruction,
          { temperature, variant: variantOf(doc) },
        );
        next = replaceHook(doc, op.conceptId, r.hook);
        summary = "Regenerated a hook";
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "generate_variations": {
        const { concept, hook } = needConcept();
        const r = await generateVariations(
          await llms(),
          doc.brief,
          concept,
          hook,
          op.platforms,
          doc.variations,
          { temperature },
        );
        next = creativeDocumentSchema.parse({
          ...doc,
          variations: [...doc.variations, ...r.variations].slice(-20),
        });
        summary = `Created ${r.variations.length} platform variations`;
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "apply_variation": {
        const v = doc.variations.find((x) => x.id === op.variationId);
        if (!v) throw new DirectorServiceError("Unknown variation.", "invalid");
        next = applyVariation(doc, v);
        summary = `Adapted for ${v.platform} (${v.durationSeconds}s)`;
        break;
      }
      case "generate_storyboard": {
        const { concept, hook } = needConcept();
        const r = await generateStoryboard(await llms(), doc.brief, concept, hook, {
          temperature,
          variant: variantOf(doc),
        });
        next = setStoryboard(doc, r.storyboard, r.cast);
        summary = `Storyboard with ${r.storyboard.scenes.length} scenes`;
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "update_scene":
        scene(op.scene.id);
        next = replaceScene(doc, op.scene);
        summary = `Edited scene ${op.scene.id}`;
        kind = "edit";
        break;
      case "regenerate_scene": {
        scene(op.sceneId);
        const r = await regenerateScene(
          await llms(),
          doc.brief,
          doc.storyboard!,
          op.sceneId,
          op.instruction,
          { temperature, variant: variantOf(doc) },
        );
        next = replaceScene(doc, r.scene);
        summary = `Regenerated scene ${op.sceneId}${op.instruction ? `: ${op.instruction}` : ""}`;
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "regenerate_narration": {
        scene(op.sceneId);
        const r = await regenerateNarration(
          await llms(),
          doc.brief,
          doc.storyboard!,
          op.sceneId,
          doc.cast.map((c) => c.speaker),
          op.instruction,
          { temperature, variant: variantOf(doc) },
        );
        next = replaceNarration(doc, op.sceneId, r.narration);
        summary = `Rewrote narration for ${op.sceneId}`;
        model = { llm: r.llm, attempts: r.attempts };
        break;
      }
      case "update_brief": {
        next = creativeDocumentSchema.parse({ ...doc, brief: briefSchema.parse(op.brief) });
        if (op.refit && next.storyboard)
          next = {
            ...next,
            storyboard: fitStoryboardToDuration(next.storyboard, next.brief.durationSeconds),
          };
        summary = `Format: ${next.brief.platform}, ${next.brief.durationSeconds}s${next.brief.aspect ? `, ${next.brief.aspect}` : ""}`;
        break;
      }
      case "fit_duration":
        if (!doc.storyboard) throw new DirectorServiceError("There is no storyboard.", "invalid");
        next = {
          ...doc,
          storyboard: fitStoryboardToDuration(doc.storyboard, doc.brief.durationSeconds),
        };
        summary = `Fitted to ${doc.brief.durationSeconds}s`;
        break;
      case "set_voice":
        next = setCastVoice(doc, op.speaker, op.voice);
        summary = `Voice for ${op.speaker}: ${op.voice?.voiceName ?? op.voice?.voiceId ?? "none"}`;
        break;
      case "restore": {
        const { data: v } = await db
          .from("director_versions")
          .select("version_number, document, session_id")
          .eq("id", op.versionId)
          .maybeSingle();
        const parsed = creativeDocumentSchema.safeParse(v?.document);
        if (!v || v.session_id !== sessionId || !parsed.success)
          throw new DirectorServiceError("That version can't be restored.", "invalid");
        next = parsed.data;
        summary = `Restored version ${v.version_number}`;
        break;
      }
    }
  } catch (error) {
    if (error instanceof DirectorError)
      throw new DirectorServiceError(error.message.slice(0, 400), "models");
    if (error instanceof DirectorServiceError) throw error;
    if (error instanceof z.ZodError)
      throw new DirectorServiceError(
        error.issues[0]?.message ?? "Some details were not valid.",
        "invalid",
      );
    if (error instanceof Error && /^Unknown /.test(error.message))
      throw new DirectorServiceError(error.message, "invalid");
    throw error;
  }

  const version = await appendVersion(
    db,
    sessionId,
    expectedVersionId,
    kind,
    summary,
    ensureCast(next),
    model?.llm,
  );
  return { version, summary, model };
}

// ─── Approve & build ───────────────────────────────────────────────────────

export interface ApprovalOutcome {
  compositionId: string;
  projectId: string;
  narration: { planned: number; generated: number; skipped: string[]; failed: string[] };
}

/**
 * Approves the current version: compiles the storyboard to a validated
 * composition (Video Engine), creates narration segments for each scene
 * (Voice Engine) and optionally generates and places them. Never renders.
 */
export async function approveAndBuild(
  db: DB,
  sessionId: string,
  expectedVersionId: string,
  options: { generateNarration: boolean },
  deps: Deps = {},
): Promise<ApprovalOutcome> {
  const loaded = await loadSession(db, sessionId);
  if (!loaded?.current)
    throw new DirectorServiceError("That session no longer exists.", "not_found");
  if (loaded.current.id !== expectedVersionId) {
    throw new DirectorServiceError(
      "This session changed in another tab or by a teammate. Reload and review again.",
      "conflict",
    );
  }
  const doc = loaded.current.document;
  const review = reviewDocument(doc);
  if (!review.canApprove) {
    throw new DirectorServiceError(
      review.issues.find((i) => i.level === "error")?.message ?? "The storyboard has errors.",
      "invalid",
    );
  }
  const built = buildComposition(doc);
  if (!built.validation.success)
    throw new DirectorServiceError("The generated composition did not validate.", "invalid");

  const { workspaceId, projectId } = loaded.session;
  const compositionId = await createCompositionFromSpec(db, {
    workspaceId,
    projectId,
    spec: built.composition,
    source: "director",
    summary: `Built by the AI Director from version ${loaded.current.number}`,
  });

  const narration: ApprovalOutcome["narration"] = {
    planned: built.narration.length,
    generated: 0,
    skipped: [],
    failed: [],
  };
  const cast = new Map(doc.cast.map((c) => [c.speaker, c]));
  const speakers = new Set(built.narration.map((n) => n.speaker));
  for (const item of built.narration) {
    const voice = cast.get(item.speaker)?.voice;
    if (!voice) {
      narration.skipped.push(`${item.sceneId} (no voice for ${item.speaker})`);
      continue;
    }
    try {
      const segmentId = await createSegment(db, workspaceId, {
        projectId,
        compositionId,
        sceneId: item.sceneId,
        role: speakers.size > 1 && item.speaker !== "Narrator" ? "dialogue" : "voiceover",
        speaker: item.speaker,
        connectionId: voice.connectionId,
        voiceId: voice.voiceId,
        voiceName: voice.voiceName,
        modelId: voice.modelId,
        language: doc.brief.language.split("-")[0],
        script: item.text,
        settings: { emotion: item.emotion, speed: item.pace },
      });
      if (options.generateNarration) {
        const outcome = await generateSegment(db, segmentId, deps);
        if (outcome.status === "succeeded") {
          await placeSegmentOnTimeline(db, {
            compositionId,
            segmentId,
            fitScene: true,
            subtitles: true,
          });
          narration.generated++;
        } else {
          narration.failed.push(`${item.sceneId}: ${outcome.error}`);
        }
      }
    } catch (error) {
      narration.failed.push(
        `${item.sceneId}: ${error instanceof Error ? error.message.slice(0, 120) : "failed"}`,
      );
    }
  }

  const { error } = await db.rpc("approve_director_version", {
    p_session_id: sessionId,
    p_version_id: expectedVersionId,
    p_composition_id: compositionId,
  });
  if (error) throw fromDbError(error);
  return { compositionId, projectId, narration };
}
