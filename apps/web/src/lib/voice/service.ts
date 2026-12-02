import "server-only";

import {
  cuesFromWordTimings,
  getRequiredSceneDurations,
  resolveAudioTracks,
  type Composition,
} from "@imagineer/video-core";
import { PROVIDERS, providersWithCapability, type ProviderId } from "@imagineer/providers/catalog";
import {
  getVoiceProvider,
  toVoiceError,
  VoiceError,
  voiceSettingsSchema,
  type SpeechResult,
  type Voice,
  type VoiceCapabilities,
  type VoiceContext,
  type VoiceModel,
  type VoiceProvider,
  type VoiceSettings,
} from "@imagineer/voice";
import { recordUsage, unlockConnection, type Deps as ApiHubDeps } from "@/lib/api-hub/service";
import type { DB } from "@/lib/video/service";
import { getComposition, updateCompositionSpec, VideoError } from "@/lib/video/service";
import { MOCK_CONNECTION_ID, segmentInputSchema, type SegmentInput } from "./schemas";

/**
 * Voice engine integration. Provider keys come from the API Hub and are only
 * decrypted here, on the server, for the duration of a provider call. Audio is
 * stored as WAV in the private `voice` bucket; compositions reference takes by
 * generation id, so they keep working if providers change.
 */

export const VOICE_BUCKET = "voice";
const VOICE_CAPABLE: ProviderId[] = providersWithCapability("voice").map((p) => p.id);

export type Deps = ApiHubDeps;

export function isMockVoiceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.VOICE_MOCK_PROVIDER === "true") return true;
  if (env.VOICE_MOCK_PROVIDER === "false") return false;
  return env.NODE_ENV !== "production";
}

// ─── Connections & voices ──────────────────────────────────────────────────

export interface VoiceConnectionOption {
  id: string;
  label: string;
  providerName: string;
  connectionProvider: ProviderId | null;
  status: string;
  defaultModelId: string;
  capabilities: VoiceCapabilities;
  /** Selectable models (providers with a static catalogue); empty = default model only. */
  models: VoiceModel[];
}

export async function listVoiceConnections(
  db: DB,
  workspaceId: string,
): Promise<VoiceConnectionOption[]> {
  const { data, error } = await db
    .from("api_credentials")
    .select("id, label, provider, status")
    .eq("workspace_id", workspaceId)
    .in("provider", VOICE_CAPABLE)
    .order("created_at");
  if (error) throw new VoiceError("error", "Could not load voice connections.");

  const options: VoiceConnectionOption[] = data.flatMap((row) => {
    const provider = getVoiceProvider(row.provider);
    if (!provider) return [];
    return [
      {
        id: row.id,
        label: row.label,
        providerName: `${PROVIDERS[row.provider].name}${row.provider === "openai_compatible" ? " (self-hosted)" : ""}`,
        connectionProvider: row.provider,
        status: row.status,
        defaultModelId: provider.defaultModelId,
        capabilities: provider.capabilities(),
        models: [...(provider.models ?? [])],
      },
    ];
  });

  if (isMockVoiceEnabled()) {
    const mock = getVoiceProvider(null)!;
    options.push({
      id: MOCK_CONNECTION_ID,
      label: "Mock voices (offline, free)",
      providerName: mock.name,
      connectionProvider: null,
      status: "healthy",
      defaultModelId: mock.defaultModelId,
      capabilities: mock.capabilities(),
      models: [],
    });
  }
  return options;
}

interface ResolvedVoiceConnection {
  provider: VoiceProvider;
  ctx: VoiceContext;
  credentialId: string | null;
  connectionProvider: ProviderId | null;
}

/** Decrypts (server-side) the connection behind a voice. */
async function resolveConnection(
  db: DB,
  connectionId: string,
  deps: Deps = {},
): Promise<ResolvedVoiceConnection> {
  if (connectionId === MOCK_CONNECTION_ID) {
    if (!isMockVoiceEnabled())
      throw new VoiceError(
        "unsupported",
        "The mock voice provider is disabled in this environment.",
      );
    return {
      provider: getVoiceProvider(null)!,
      ctx: {},
      credentialId: null,
      connectionProvider: null,
    };
  }
  let connection;
  try {
    connection = await unlockConnection(db, connectionId, deps);
  } catch (error) {
    throw new VoiceError(
      "invalid_key",
      error instanceof Error ? error.message : "The connection could not be used.",
    );
  }
  const provider = getVoiceProvider(connection.provider);
  if (!provider)
    throw new VoiceError(
      "unsupported",
      `${PROVIDERS[connection.provider].name} connections can't generate speech.`,
    );
  return {
    provider,
    ctx: { apiKey: connection.apiKey, baseUrl: connection.baseUrl, fetch: deps.fetch },
    credentialId: connection.credentialId,
    connectionProvider: connection.provider,
  };
}

export async function listVoices(
  db: DB,
  connectionId: string,
  deps: Deps = {},
  options: { modelId?: string } = {},
): Promise<Voice[]> {
  const { provider, ctx } = await resolveConnection(db, connectionId, deps);
  return provider.listVoices(ctx, options);
}

/** A playable preview: a public sample URL, or a short synthesized clip (data URI). */
export async function previewVoice(
  db: DB,
  connectionId: string,
  voice: Voice,
  deps: Deps = {},
  options: { modelId?: string; language?: string } = {},
): Promise<string | null> {
  const { provider, ctx } = await resolveConnection(db, connectionId, deps);
  const preview = await provider.previewVoice(ctx, voice, options);
  if (preview.kind === "url") return preview.url;
  if (preview.kind === "audio")
    return `data:audio/wav;base64,${Buffer.from(preview.result.audio).toString("base64")}`;
  return null;
}

// ─── Segments ──────────────────────────────────────────────────────────────

function voiceProviderId(connectionId: string, connectionProvider: ProviderId | null) {
  if (connectionId === MOCK_CONNECTION_ID) return "mock" as const;
  return getVoiceProvider(connectionProvider)?.id ?? null;
}

/** Creates a segment; with a speaker name the voice is stored on that character for reuse. */
export async function createSegment(
  db: DB,
  workspaceId: string,
  input: SegmentInput,
): Promise<string> {
  const parsed = segmentInputSchema.parse(input);
  let connectionProvider: ProviderId | null = null;
  if (parsed.connectionId !== MOCK_CONNECTION_ID) {
    const { data } = await db
      .from("api_credentials")
      .select("provider")
      .eq("id", parsed.connectionId)
      .maybeSingle();
    if (!data) throw new VoiceError("invalid_request", "That connection no longer exists.");
    connectionProvider = data.provider;
  }
  const provider = voiceProviderId(parsed.connectionId, connectionProvider);
  if (!provider) throw new VoiceError("unsupported", "That connection can't generate speech.");

  const voice = {
    voice_provider: provider,
    credential_id: parsed.connectionId === MOCK_CONNECTION_ID ? null : parsed.connectionId,
    voice_id: parsed.voiceId,
    voice_name: parsed.voiceName ?? null,
    model_id: parsed.modelId ?? null,
    settings: parsed.settings,
  };

  let characterId: string | null = null;
  if (parsed.speaker) {
    // Explicit lookup + update/insert: members may update voice fields but not
    // ownership columns, so an upsert (which updates every column) is refused.
    const { data: existing } = await db
      .from("voice_characters")
      .select("id")
      .eq("project_id", parsed.projectId)
      .eq("name", parsed.speaker)
      .maybeSingle();
    const write = existing
      ? db
          .from("voice_characters")
          .update({ language: parsed.language ?? null, ...voice })
          .eq("id", existing.id)
          .select("id")
          .single()
      : db
          .from("voice_characters")
          .insert({
            workspace_id: workspaceId,
            project_id: parsed.projectId,
            name: parsed.speaker,
            language: parsed.language ?? null,
            ...voice,
          })
          .select("id")
          .single();
    const { data: character, error } = await write;
    if (error || !character)
      throw new VoiceError("invalid_request", "Could not save the character's voice.");
    characterId = character.id;
  }

  const { count } = await db
    .from("narration_segments")
    .select("id", { count: "exact", head: true })
    .eq("composition_id", parsed.compositionId);

  const { data, error } = await db
    .from("narration_segments")
    .insert({
      workspace_id: workspaceId,
      project_id: parsed.projectId,
      composition_id: parsed.compositionId,
      scene_id: parsed.sceneId ?? null,
      role: parsed.role,
      character_id: characterId,
      script: parsed.script,
      language: parsed.language ?? null,
      position: count ?? 0,
      ...(characterId ? {} : voice),
    })
    .select("id")
    .single();
  if (error) throw new VoiceError("invalid_request", "Could not save the narration segment.");
  return data.id;
}

export async function deleteSegment(db: DB, segmentId: string): Promise<void> {
  const { data, error } = await db
    .from("narration_segments")
    .delete()
    .eq("id", segmentId)
    .select("id");
  if (error || !data?.length)
    throw new VoiceError("invalid_request", "You can't delete that segment.");
}

export interface TakeSummary {
  id: string;
  status: "generating" | "succeeded" | "failed";
  durationMs: number | null;
  voiceName: string | null;
  provider: string;
  modelId: string | null;
  warnings: string[];
  error: string | null;
  createdAt: string;
}

export interface SegmentSummary {
  id: string;
  sceneId: string | null;
  role: "voiceover" | "dialogue";
  speaker: string | null;
  script: string;
  language: string | null;
  voiceLabel: string;
  currentTakeId: string | null;
  takes: TakeSummary[];
  /** Short-lived URL for the selected take. */
  audioUrl: string | null;
  onTimeline: boolean;
}

export async function listSegments(
  db: DB,
  compositionId: string,
  composition: Composition | null,
): Promise<SegmentSummary[]> {
  const { data, error } = await db
    .from("narration_segments")
    .select(
      "id, scene_id, role, script, language, voice_provider, voice_id, voice_name, current_generation_id, position, voice_characters(name, voice_name, voice_id), voice_generations!voice_generations_segment_id_fkey(id, status, duration_ms, voice_name, voice_provider, model_id, warnings, error, created_at, storage_path)",
    )
    .eq("composition_id", compositionId)
    .order("position");
  if (error) throw new VoiceError("error", "Could not load narration.");

  const current = data.flatMap((s) => {
    const take = (s.voice_generations ?? []).find((g) => g.id === s.current_generation_id);
    return take?.storage_path ? [take.storage_path] : [];
  });
  const urls = new Map<string, string>();
  if (current.length) {
    const { data: signed } = await db.storage.from(VOICE_BUCKET).createSignedUrls(current, 3600);
    for (const entry of signed ?? [])
      if (entry.path && entry.signedUrl) urls.set(entry.path, entry.signedUrl);
  }
  const placed = new Set((composition?.audio ?? []).map((t) => t.segmentId).filter(Boolean));

  return data.map((s) => {
    const character = s.voice_characters as unknown as {
      name: string;
      voice_name: string | null;
      voice_id: string;
    } | null;
    const takes = [...(s.voice_generations ?? [])]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((g) => ({
        id: g.id,
        status: g.status,
        durationMs: g.duration_ms,
        voiceName: g.voice_name,
        provider: g.voice_provider,
        modelId: g.model_id,
        warnings: Array.isArray(g.warnings) ? (g.warnings as string[]) : [],
        error: g.error,
        createdAt: g.created_at,
      }));
    const take = (s.voice_generations ?? []).find((g) => g.id === s.current_generation_id);
    return {
      id: s.id,
      sceneId: s.scene_id,
      role: s.role as "voiceover" | "dialogue",
      speaker: character?.name ?? null,
      script: s.script,
      language: s.language,
      voiceLabel: character
        ? (character.voice_name ?? character.voice_id)
        : (s.voice_name ?? s.voice_id ?? "—"),
      currentTakeId: s.current_generation_id,
      takes,
      audioUrl: take?.storage_path ? (urls.get(take.storage_path) ?? null) : null,
      onTimeline: placed.has(s.id),
    };
  });
}

// ─── Generation ────────────────────────────────────────────────────────────

export type GenerationOutcome =
  | { status: "succeeded"; generationId: string; durationMs: number; warnings: string[] }
  | { status: "failed"; generationId: string | null; code: string; error: string };

/**
 * Generates (or regenerates) one segment: start → synthesize → upload →
 * complete. Every attempt is recorded as a take; failures keep the previous
 * take selected.
 */
export async function generateSegment(
  db: DB,
  segmentId: string,
  deps: Deps = {},
): Promise<GenerationOutcome> {
  const { data: seg, error } = await db
    .from("narration_segments")
    .select("*, voice_characters(*)")
    .eq("id", segmentId)
    .maybeSingle();
  if (error || !seg)
    return {
      status: "failed",
      generationId: null,
      code: "not_found",
      error: "That segment no longer exists.",
    };

  const character = seg.voice_characters as unknown as {
    voice_provider: string;
    credential_id: string | null;
    voice_id: string;
    voice_name: string | null;
    model_id: string | null;
    language: string | null;
    settings: unknown;
  } | null;
  const voice = character ?? seg;
  const connectionId =
    voice.credential_id ?? (voice.voice_provider === "mock" ? MOCK_CONNECTION_ID : null);
  if (!connectionId || !voice.voice_id) {
    return {
      status: "failed",
      generationId: null,
      code: "invalid_request",
      error: "This voice's connection was removed from the API Hub. Choose a new voice.",
    };
  }

  let resolved: ResolvedVoiceConnection;
  try {
    resolved = await resolveConnection(db, connectionId, deps);
  } catch (e) {
    const v = toVoiceError(e);
    return {
      status: "failed",
      generationId: null,
      code: v.code,
      error: e instanceof VoiceError ? e.message : v.message,
    };
  }
  const { provider, ctx, credentialId, connectionProvider } = resolved;
  const settings: VoiceSettings = voiceSettingsSchema.safeParse(voice.settings).data ?? {};
  const language = seg.language ?? character?.language ?? undefined;
  const modelId = voice.model_id ?? provider.defaultModelId;

  // Neighbouring lines help some providers keep intonation continuous.
  let previousText: string | undefined;
  let nextText: string | undefined;
  if (provider.capabilities(modelId).segmentContext && seg.composition_id) {
    const { data: siblings } = await db
      .from("narration_segments")
      .select("id, script, position")
      .eq("composition_id", seg.composition_id)
      .order("position");
    const index = (siblings ?? []).findIndex((s) => s.id === seg.id);
    previousText = siblings?.[index - 1]?.script;
    nextText = siblings?.[index + 1]?.script;
  }

  const { data: generationId, error: startError } = await db.rpc("start_voice_generation", {
    p_segment_id: seg.id,
    p_voice_provider: provider.id,
    p_voice_id: voice.voice_id,
    p_script: seg.script,
    p_connection_provider: connectionProvider ?? undefined,
    p_credential_id: credentialId ?? undefined,
    p_model_id: modelId,
    p_voice_name: voice.voice_name ?? undefined,
    p_language: language,
    p_settings: settings,
  });
  if (startError || !generationId) {
    const message =
      startError?.code === "54000"
        ? "Too many voice generations are running in this workspace. Try again in a moment."
        : startError?.code === "42501"
          ? "You don't have permission to generate voice in this workspace."
          : "Could not start the generation.";
    return {
      status: "failed",
      generationId: null,
      code: startError?.code === "54000" ? "rate_limited" : "error",
      error: message,
    };
  }

  const started = performance.now();
  let result: SpeechResult;
  try {
    result = await provider.synthesize(ctx, {
      text: seg.script,
      voiceId: voice.voice_id,
      modelId,
      language,
      settings,
      previousText,
      nextText,
    });
    const path = `${seg.workspace_id}/${seg.id}/${generationId}.wav`;
    const { error: uploadError } = await db.storage
      .from(VOICE_BUCKET)
      .upload(path, result.audio, { contentType: "audio/wav", upsert: false });
    if (uploadError) throw new VoiceError("error", "Could not store the generated audio.");

    const { data: completed, error: completeError } = await db.rpc("complete_voice_generation", {
      p_generation_id: generationId,
      p_storage_path: path,
      p_mime_type: result.mimeType,
      p_duration_ms: result.durationMs,
      p_sample_rate: result.sampleRate,
      p_characters: result.characters,
      p_words: result.words as unknown as never,
      p_timing_source: result.timingSource,
      p_warnings: result.warnings as unknown as never,
      p_provider_request_id: result.providerRequestId,
    });
    if (completeError || !completed)
      throw new VoiceError("error", "Could not save the generated take.");
  } catch (e) {
    const v = toVoiceError(e);
    const message = e instanceof VoiceError ? e.message : v.message;
    const providerRequestId = e instanceof VoiceError ? e.providerRequestId : undefined;
    await db.rpc("fail_voice_generation", {
      p_generation_id: generationId,
      p_error: message,
      p_error_code: v.code,
      p_provider_request_id: providerRequestId,
    });
    if (connectionProvider && credentialId) {
      await recordUsage(db, {
        workspaceId: seg.workspace_id,
        credentialId,
        provider: connectionProvider,
        model: modelId,
        operation: "voice.tts",
        succeeded: false,
        latencyMs: Math.round(performance.now() - started),
        unit: "characters",
        providerRequestId,
      }).catch(() => {});
    }
    return { status: "failed", generationId, code: v.code, error: message };
  }

  if (connectionProvider && credentialId) {
    await recordUsage(db, {
      workspaceId: seg.workspace_id,
      credentialId,
      provider: connectionProvider,
      model: modelId,
      operation: "voice.tts",
      succeeded: true,
      inputTokens: result.characters,
      latencyMs: Math.round(performance.now() - started),
      unit: "characters",
      providerRequestId: result.providerRequestId,
    }).catch(() => {});
  }
  return {
    status: "succeeded",
    generationId,
    durationMs: result.durationMs,
    warnings: result.warnings,
  };
}

export async function selectTake(db: DB, segmentId: string, generationId: string): Promise<void> {
  const { error } = await db.rpc("select_voice_generation", {
    p_segment_id: segmentId,
    p_generation_id: generationId,
  });
  if (error) throw new VoiceError("invalid_request", "That take can't be selected.");
}

// ─── Timeline ──────────────────────────────────────────────────────────────

const SCENE_PADDING_SECONDS = 0.5;

/**
 * Pure: adds or updates a segment's voice track. Re-placing a regenerated
 * segment keeps its timing and only swaps the audio.
 */
export function placeTakeOnComposition(
  c: Composition,
  take: {
    segmentId: string;
    generationId: string;
    durationMs: number;
    role: "voiceover" | "dialogue";
    sceneId: string | null;
    speaker: string | null;
    label: string;
    words: { text: string; startMs: number; endMs: number }[];
  },
  options: { fitScene: boolean; subtitles: boolean },
): Composition {
  const short = take.segmentId.slice(0, 8);
  const existing = c.audio.find((t) => t.segmentId === take.segmentId);
  const assetId = existing?.assetId ?? `voice-${short}`;
  const sceneId =
    take.sceneId && c.scenes.some((s) => s.id === take.sceneId) ? take.sceneId : undefined;
  const before = existing
    ? resolveAudioTracks(c).find((r) => r.track.id === existing.id)
    : undefined;

  const assets = {
    ...c.assets,
    [assetId]: {
      kind: "voice" as const,
      generationId: take.generationId,
      durationMs: take.durationMs,
      label: take.label.slice(0, 200),
    },
  };
  const track = existing
    ? { ...existing, durationInFrames: undefined }
    : {
        id: `vo-${short}`,
        assetId,
        role: take.role,
        sceneId,
        startFrame: sceneId ? Math.round(c.fps * 0.25) : 0,
        speaker: take.speaker ?? undefined,
        segmentId: take.segmentId,
        trimStartSeconds: 0,
        volume: 1,
        fadeInFrames: 0,
        fadeOutFrames: 0,
      };
  let next: Composition = {
    ...c,
    assets,
    audio: existing ? c.audio.map((t) => (t.id === existing.id ? track : t)) : [...c.audio, track],
  };

  if (options.fitScene && sceneId) {
    const required = getRequiredSceneDurations(next)[sceneId] ?? 0;
    const padded = required + Math.round(SCENE_PADDING_SECONDS * c.fps);
    next = {
      ...next,
      scenes: next.scenes.map((s) =>
        s.id === sceneId && s.durationInFrames < padded ? { ...s, durationInFrames: padded } : s,
      ),
    };
  }

  if (options.subtitles && take.words.length) {
    const placed = resolveAudioTracks(next).find((r) => r.track.id === track.id)!;
    const overlaps = (
      cue: { startFrame: number; endFrame: number },
      w: { start: number; end: number } | undefined,
    ) => !!w && cue.startFrame < w.end && cue.endFrame > w.start;
    const kept = next.subtitles.filter((cue) => !overlaps(cue, before) && !overlaps(cue, placed));
    next = {
      ...next,
      subtitles: [...kept, ...cuesFromWordTimings(take.words, placed.start, c.fps)].sort(
        (a, b) => a.startFrame - b.startFrame,
      ),
    };
  }
  return next;
}

export async function placeSegmentOnTimeline(
  db: DB,
  input: { compositionId: string; segmentId: string; fitScene: boolean; subtitles: boolean },
): Promise<void> {
  const record = await getComposition(db, input.compositionId);
  if (!record?.composition) throw new VideoError("Fix the composition's errors first.", "invalid");

  const { data: seg } = await db
    .from("narration_segments")
    .select(
      "id, composition_id, scene_id, role, script, current_generation_id, voice_characters(name)",
    )
    .eq("id", input.segmentId)
    .maybeSingle();
  if (!seg || seg.composition_id !== input.compositionId)
    throw new VoiceError("invalid_request", "That segment belongs to another composition.");
  if (!seg.current_generation_id)
    throw new VoiceError("invalid_request", "Generate the segment first.");

  const { data: take } = await db
    .from("voice_generations")
    .select("id, status, duration_ms, words")
    .eq("id", seg.current_generation_id)
    .maybeSingle();
  if (!take || take.status !== "succeeded" || !take.duration_ms)
    throw new VoiceError("invalid_request", "The selected take is not ready.");

  const next = placeTakeOnComposition(
    record.composition,
    {
      segmentId: seg.id,
      generationId: take.id,
      durationMs: take.duration_ms,
      role: seg.role as "voiceover" | "dialogue",
      sceneId: seg.scene_id,
      speaker: (seg.voice_characters as unknown as { name: string } | null)?.name ?? null,
      label: seg.script,
      words: Array.isArray(take.words)
        ? (take.words as { text: string; startMs: number; endMs: number }[])
        : [],
    },
    input,
  );
  await updateCompositionSpec(db, input.compositionId, JSON.stringify(next), {
    expectedRevision: record.revision,
    source: "narration",
    summary: `Placed narration: ${seg.script.slice(0, 120)}`,
  });
}

/**
 * Signed URLs (1 h) for a composition's voice assets, for the browser preview.
 * Only takes from the composition's own workspace resolve — the same rule the
 * render worker enforces.
 */
export async function resolveVoiceAssetUrls(
  db: DB,
  workspaceId: string,
  c: Composition | null,
): Promise<Record<string, string>> {
  if (!c) return {};
  const voiceAssets = Object.entries(c.assets).flatMap(([id, a]) =>
    a.kind === "voice" ? [[id, a.generationId] as const] : [],
  );
  if (!voiceAssets.length) return {};
  const { data } = await db
    .from("voice_generations")
    .select("id, storage_path")
    .in(
      "id",
      voiceAssets.map(([, g]) => g),
    )
    .eq("workspace_id", workspaceId)
    .eq("status", "succeeded");
  const paths = new Map(
    (data ?? []).flatMap((g) => (g.storage_path ? [[g.id, g.storage_path] as const] : [])),
  );
  if (!paths.size) return {};
  const { data: signed } = await db.storage
    .from(VOICE_BUCKET)
    .createSignedUrls([...paths.values()], 3600);
  const byPath = new Map(
    (signed ?? []).flatMap((s) => (s.path && s.signedUrl ? [[s.path, s.signedUrl] as const] : [])),
  );
  return Object.fromEntries(
    voiceAssets.flatMap(([assetId, generationId]) => {
      const url = byPath.get(paths.get(generationId) ?? "");
      return url ? [[assetId, url]] : [];
    }),
  );
}
