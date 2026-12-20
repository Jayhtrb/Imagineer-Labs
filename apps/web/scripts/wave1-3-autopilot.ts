/**
 * Wave 1.3 acceptance driver: Autopilot planning/execution, run inspection and
 * a live visual-failure detection + multi-frame repair demonstration.
 *
 * Usage (from apps/web, with the production worker + browser worker running):
 *   NODE_OPTIONS="--conditions=react-server" pnpm exec tsx scripts/wave1-3-autopilot.ts <command> ...
 * Commands:
 *   start <explainer|documentary|educational|documentary3> [durationSeconds] [toleranceSeconds]
 *   (documentary3 = the Wave 1.4 3-minute documentary "The Hidden Technology Behind Your Everyday Life")
 *   wait <runId> [timeoutSeconds]
 *   status <runId>
 *   plan <runId>
 *   evidence <runId>
 *   visual-failure-demo
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function loadEnvFile(file: string): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    const value = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, ".secrets/supabase.env"));
loadEnvFile(path.join(ROOT, ".secrets/app.env"));

function readLogin(file: string): { email: string; password: string } | null {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, "utf8");
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(raw)?.[0];
  const password = /^password=(.+)$/m.exec(raw)?.[1]?.trim();
  return email && password ? { email, password } : null;
}

const FORMATS: Record<
  string,
  {
    topic: string;
    creativeBrief: string;
    includeImages: boolean;
    includeMusic?: boolean;
    durationSeconds?: number;
    toleranceSeconds?: number;
  }
> = {
  explainer: {
    topic: "How tiny daily habits compound into remarkable change",
    creativeBrief:
      "Create a 12-second animated explainer in three visually distinct scenes that teaches how 1% daily improvement compounds. Scene 1: an AI Browser Studio STICK-FIGURE explainer (technique browser.studio, studioKind stick-figure) with a walking/pointing stick character, headline and simple diagram showing a small daily step. Scene 2: a KINETIC TYPOGRAPHY scene using Huashu Art Motion (technique huashu.motion, huashuGrammar y5_kinetic_type) that makes the core idea memorable with bold moving type and a clear statement. Scene 3: an AI Browser Studio ANIMATED INFOGRAPHIC (technique browser.studio, studioKind infographic) showing the math of 1% better daily: 1.01^365 ≈ 37.8x better over a year, with bars/counters that visibly count up. Use three different scenes, at most two Browser Studio scenes, no generated still images, clear narration and on-screen text.",
    includeImages: false,
  },
  documentary: {
    topic: "The hidden cost of fast fashion",
    creativeBrief:
      "Create a 12-second cinematic mini-documentary with narration, generated imagery and transitions. Use at least one AI Browser Studio cinematic scene (technique browser.studio, studioKind cinematic) with atmospheric camera movement over garments/textiles, and at least one documentary still scene (technique image.generate) with a cinematic photograph of discarded clothing or a textile factory; add a third contrasting scene with an available browser engine or generated still. Use fade/slide/zoom transitions deliberately, a serious documentary tone, precise narration and on-screen text. Avoid using generated stills for every scene; keep the piece visually varied and coherent.",
    includeImages: true,
  },
  documentary3: {
    topic: "The Hidden Technology Behind Your Everyday Life",
    includeImages: true,
    includeMusic: true,
    durationSeconds: 180,
    toleranceSeconds: 6,
    creativeBrief:
      'Create a premium documentary-style explainer titled "The Hidden Technology Behind Your Everyday Life" for a general audience, approximately 3 minutes long. ' +
      "Narrative: explore how invisible technologies — GPS, internet infrastructure, cloud computing, artificial intelligence and digital payments — quietly power everyday life. " +
      "Plan EXACTLY 10 scenes for the 180-second film. Required story arc and chapter coverage: (1) cinematic documentary opening hook (10–12 seconds, one strong hook idea); (2) GPS — satellite positioning as a digital compass; (3) internet infrastructure — how a message travels through fiber-optic cables and data centers (animated numbered-step diagram); (4) cloud computing — distant servers running everyday apps; (5) artificial intelligence — inside an AI answer: data, models and inference (animated numbered-step diagram); (6) digital payments — what happens in the instant after a tap; (7) 'A Day in Your Life' — five systems, one morning: an animated flow diagram showing how GPS, internet, cloud, AI and payments interlock from waking to sleeping; (8) 'The Invisible Thread' — a kinetic-typography statement scene tying the five systems together; (9) a human, reflective chapter about people, access, trust, or the hidden footprint of these systems; (10) a satisfying conclusion and takeaway. EVERY named technology (GPS, internet infrastructure, cloud computing, artificial intelligence, digital payments) MUST have its own dedicated chapter with substantive narration. " +
      "Narration: write 370–400 spoken words total (minimum 360; roughly 34–42 words per scene; the short opening and kinetic-typography scene may be shorter), filling about 85–90% of the 180 seconds at ~2.5 words/second. Do NOT under-write: a nearly silent 3-minute video is not acceptable. Every scene must have a concrete, vivid opening line; keep narration accurate, engaging and accessible. " +
      "Production mix (required for a reliable, varied render): (a) Scene 1 ONLY uses Browser Studio: technique browser.studio, studioKind cinematic; the runtime executes the built-in Cinematic Sunrise camera-movement template with your hook title and statement copy — give it a strong short title and a concise statement drawn from the hook. Do NOT create a second Browser Studio scene. (b) Use image.generate for EXACTLY FOUR scenes — the cinematic photographic chapters (GPS, cloud computing, digital payments and the human perspective scene, or another assignment that covers those beats); cinematic documentary stills with no text, captions or logos. (c) Use ONE Huashu Art Motion kinetic-typography statement scene (technique huashu.motion, huashuGrammar y5_kinetic_type) for 'The Invisible Thread' (around 13–16 seconds). (d) Use native motion.2d for the remaining FOUR scenes (internet infrastructure, artificial intelligence, 'A Day in Your Life', and the conclusion). For the three explanatory native scenes, include a `diagram` object with 2–6 numbered steps and short labels so the composition renderer builds an animated diagram/infographic; the conclusion may be a clean native takeaway card. Do not use lineart, papercraft, hyperframes or additional browser clips. " +
      "Visual direction: visually distinct chapters, coherent premium palette (deep navy, warm coral/amber, off-white) and bold geometric sans typography; no two consecutive scenes should use the same visual treatment; smooth, deliberate transitions (mostly fade, with slide/zoom where they serve a chapter change); original background music; word-timed subtitles; strong opening hook and satisfying conclusion. Do not shorten the piece to fit any limitation — deliver approximately 180 seconds. Every scene needs a clear purpose, rich direction (visual approach, motion, composition, transition out, pacing, narration relationship), a Director-selected fallbackTechnique (never the same engine or image.generate; motion.2d/native is acceptable for native scenes) and a narration line that fits its allocated duration.",
  },
  educational: {
    topic: "Why the sky is blue",
    creativeBrief:
      "Create a 12-second educational explainer with whiteboard/diagram animation, explanatory narration and subtitles. Scene 1: ONE AI Browser Studio WHITEBOARD scene (technique browser.studio, studioKind whiteboard) that draws the sun, atmosphere and Earth and writes the key idea. Scene 2: a diagram/math animation using Huashu Art Motion (technique huashu.motion, huashuGrammar t1_3b1b) showing light scattering by air molecules. Scene 3: an animated diagram/infographic using Huashu Art Motion (technique huashu.motion, huashuGrammar y5_kinetic_type or t1_3b1b) comparing blue vs red light scattering with a clear takeaway. Use exactly ONE Browser Studio scene (the whiteboard opener), no second Browser Studio project, no generated still images, explanatory narration and word-timed subtitles; keep visual variety across the three scenes.",
    includeImages: false,
  },
};

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase environment is not configured.");
  const db = createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let userId: string | null = null;
  for (const name of ["guest-login.txt", "owner-login.txt"]) {
    const login = readLogin(path.join(ROOT, ".secrets", name));
    if (!login) continue;
    const { data, error } = await db.auth.signInWithPassword(login);
    if (!error && data.user) {
      userId = data.user.id;
      break;
    }
  }
  if (!userId) throw new Error("No demo account could sign in.");
  const { data: membership } = await db
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!membership) throw new Error("No workspace membership found.");
  const workspaceId = membership.workspace_id;

  const prod = await import("@/lib/production/service");

  if (command === "start") {
    const format = args[0] ?? "explainer";
    const preset = FORMATS[format];
    if (!preset)
      throw new Error(`Unknown format: ${format}. Use explainer|documentary|educational.`);
    const durationSeconds = args[1] ? Number(args[1]) : (preset.durationSeconds ?? 12);
    const tolerance = args[2] ? Number(args[2]) : (preset.toleranceSeconds ?? 4);
    const brief = {
      topic: preset.topic,
      creativeBrief: preset.creativeBrief,
      platform: "youtube",
      aspectRatio: "16:9",
      durationSeconds,
      durationToleranceSeconds: tolerance,
      includeImages: preset.includeImages,
      includeNarration: true,
      includeMusic: preset.includeMusic === true,
      includeResearch: false,
      includeSceneProduction: true,
      autopilot: true,
    };
    const started = await prod.startProduction(db, {
      workspaceId,
      userId,
      brief,
      budget: { maxCostUsd: 50, allowUnknownCosts: true },
    });
    console.log(
      JSON.stringify(
        { format, runId: started.runId, productionProjectId: started.projectId, brief },
        null,
        2,
      ),
    );
    return;
  }

  const runId = args[0];
  if (!runId) throw new Error(`${command} needs a runId.`);

  if (command === "status") {
    const detail = await prod.getProductionRunDetail(db, runId);
    if (!detail) throw new Error("Run not found.");
    console.log(
      JSON.stringify(
        {
          runId,
          status: detail.run.status,
          currentStage: detail.run.currentStage,
          error: detail.run.error,
          retries: detail.retries,
          totalCostUsd: detail.totalCostUsd,
          usage: detail.usage,
          cost: detail.cost,
          totalDurationMs: detail.totalDurationMs,
          stages: detail.stages.map((stage) => ({
            key: stage.key,
            type: stage.type,
            title: stage.title,
            capability: stage.capability,
            status: stage.status,
            attempt: stage.attempt,
            error: stage.error,
            durationMs:
              stage.startedAt && stage.finishedAt
                ? new Date(stage.finishedAt).getTime() - new Date(stage.startedAt).getTime()
                : null,
          })),
          videoUrl: detail.videoUrl,
          deliverables: detail.run.deliverables,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "plan") {
    const detail = await prod.getProductionRunDetail(db, runId);
    if (!detail) throw new Error("Run not found.");
    const run = detail.run;
    console.log(
      JSON.stringify(
        {
          runId,
          title: run.title,
          status: run.status,
          brief: run.brief,
          plan: {
            capabilities: run.plan?.capabilities,
            stages: run.plan?.stages.map((stage) => ({
              key: stage.key,
              type: stage.type,
              capability: stage.capability,
              input: stage.input,
              dependsOn: stage.dependsOn,
              required: stage.required,
            })),
            director: run.plan?.director,
            recovery: run.plan?.recovery ?? [],
          },
          storyboard: {
            totalDurationSeconds: run.storyboard?.totalDurationSeconds,
            timing: run.storyboard?.timing,
            requiredCapabilities: run.storyboard?.requiredCapabilities,
            scenes: run.storyboard?.scenes.map((scene) => ({
              id: scene.id,
              title: scene.title,
              purpose: scene.purpose,
              technique: scene.productionTechnique,
              studioKind: scene.studioKind,
              huashuGrammar: scene.huashuGrammar,
              fallbackTechnique: scene.fallbackTechnique,
              fallbackReason: scene.fallbackReason,
              fallbackSelectedBy: scene.fallbackSelectedBy,
              durationSeconds: scene.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0),
              transitionIn: scene.shots[0]?.transitionIn,
              narration: scene.shots.map((shot) => shot.narration).join(" "),
              onScreenText: scene.shots[0]?.onScreenText,
              direction: scene.direction,
            })),
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "wait") {
    const timeoutSeconds = args[1] ? Number(args[1]) : 600;
    const startedAt = Date.now();
    let last = "";
    while (Date.now() - startedAt < timeoutSeconds * 1000) {
      const detail = await prod.getProductionRunDetail(db, runId);
      if (!detail) throw new Error("Run not found.");
      const snapshot = `${detail.run.status}|${detail.run.currentStage ?? ""}|${detail.run.error ?? ""}`;
      if (snapshot !== last) {
        last = snapshot;
        console.log(`[${new Date().toISOString()}] ${snapshot}`);
      }
      if (["awaiting_review", "failed", "canceled", "delivered"].includes(detail.run.status)) {
        console.log(
          JSON.stringify(
            {
              runId,
              status: detail.run.status,
              currentStage: detail.run.currentStage,
              error: detail.run.error,
              elapsedMs: Date.now() - startedAt,
              retries: detail.retries,
              totalCostUsd: detail.totalCostUsd,
              usage: detail.usage,
              cost: detail.cost,
              stages: detail.stages.map((stage) => ({
                key: stage.key,
                capability: stage.capability,
                status: stage.status,
                attempt: stage.attempt,
                error: stage.error,
              })),
            },
            null,
            2,
          ),
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    throw new Error(`Timed out waiting for ${runId}`);
  }

  if (command === "evidence") {
    const detail = await prod.getProductionRunDetail(db, runId);
    if (!detail) throw new Error("Run not found.");
    const run = detail.run;
    const stageOutput = (key: string) =>
      detail.stages.find((stage) => stage.key === key)?.output ?? null;
    const renderJobId = detail.stages.find((stage) => stage.type === "render")?.output?.jobId;
    let renderJob: Record<string, unknown> | null = null;
    if (typeof renderJobId === "string") {
      const { data } = await db
        .from("render_jobs")
        .select("id, status, output_path, output_bytes, media_probe, assembly, render_ms")
        .eq("id", renderJobId)
        .maybeSingle();
      renderJob = (data as Record<string, unknown> | null) ?? null;
    }
    const clips = detail.stages
      .filter((stage) => stage.type === "scene_production")
      .flatMap((stage) => {
        const clipsRaw = Array.isArray(stage.output?.clips)
          ? (stage.output.clips as Array<Record<string, unknown>>)
          : [];
        return clipsRaw.map((clip) => ({
          stageKey: stage.key,
          capability: stage.capability,
          sceneId: clip.sceneId,
          engine: clip.engine,
          browserJobId: clip.browserJobId,
          frames: clip.frames,
          storagePath: clip.storagePath,
          studioProjectId: clip.studioProjectId ?? null,
          studioVersionId: clip.studioVersionId ?? null,
        }));
      });
    const studioVersionIds = clips
      .map((clip) => clip.studioVersionId)
      .filter((id): id is string => Boolean(id));
    let studioVersions: Array<Record<string, unknown>> = [];
    if (studioVersionIds.length > 0) {
      const { data } = await db
        .from("browser_studio_versions")
        .select(
          "id, project_id, version_number, source, label, diagnostics, preview_storage_path, clip_storage_path, clip_status",
        )
        .in("id", studioVersionIds);
      studioVersions = (data ?? []).map((row) => {
        const diag = (row.diagnostics ?? {}) as Record<string, unknown>;
        const frames = Array.isArray(diag.frames)
          ? (diag.frames as Array<Record<string, unknown>>)
          : [];
        return {
          id: row.id,
          projectId: row.project_id,
          versionNumber: row.version_number,
          source: row.source,
          label: row.label,
          diagnosticsKind: diag.kind ?? null,
          diagnosticsOk: diag.ok ?? null,
          summary: diag.summary ?? null,
          motion: diag.motion ?? null,
          text: diag.text ?? null,
          defects: diag.defects ?? null,
          frames: frames.map((frame) => ({
            frame: frame.frame,
            ratio: frame.ratio,
            nonBlank: frame.nonBlank,
            meanLuma: frame.meanLuma,
            lumaStdDev: frame.lumaStdDev,
            diffFromPrevious: frame.diffFromPrevious,
            storagePath: frame.storagePath,
          })),
        };
      });
    }
    console.log(
      JSON.stringify(
        {
          runId,
          title: run.title,
          status: run.status,
          brief: run.brief,
          timing: {
            storyboard: run.storyboard?.timing ?? null,
            narration: stageOutput("narration")?.timing ?? null,
            qa: stageOutput("quality_check")?.timing ?? null,
            renderCompliance: stageOutput("render")?.durationCompliance ?? null,
            renderDurationMs: stageOutput("render")?.durationMs ?? null,
          },
          plan: {
            stages: run.plan?.stages.map((stage) => ({
              key: stage.key,
              capability: stage.capability,
              input: stage.input,
            })),
            recovery: run.plan?.recovery ?? [],
          },
          scenes: run.storyboard?.scenes.map((scene) => ({
            id: scene.id,
            title: scene.title,
            technique: scene.productionTechnique,
            studioKind: scene.studioKind,
            huashuGrammar: scene.huashuGrammar,
            fallbackTechnique: scene.fallbackTechnique,
            fallbackReason: scene.fallbackReason,
            fallbackSelectedBy: scene.fallbackSelectedBy,
            durationSeconds: scene.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0),
            transitionIn: scene.shots[0]?.transitionIn,
            direction: scene.direction,
          })),
          stages: detail.stages.map((stage) => ({
            key: stage.key,
            title: stage.title,
            capability: stage.capability,
            status: stage.status,
            attempt: stage.attempt,
            error: stage.error,
            provider: stage.provider ?? null,
            model: stage.model ?? null,
            costUsd: stage.costUsd ?? null,
            usage: stage.usage ?? [],
          })),
          clips,
          studioVersions,
          images: Array.isArray(stageOutput("assets")?.images) ? stageOutput("assets")?.images : [],
          narration: {
            segments: stageOutput("narration")?.segments ?? [],
            timing: stageOutput("narration")?.timing ?? null,
            fallbacks: stageOutput("narration")?.fallbacks ?? null,
          },
          renderJob: renderJob
            ? {
                id: renderJob.id,
                status: renderJob.status,
                outputPath: renderJob.output_path,
                outputBytes: renderJob.output_bytes,
                renderMs: renderJob.render_ms,
                assembly: renderJob.assembly,
                mediaProbe: renderJob.media_probe,
              }
            : null,
          music: {
            musicBed: stageOutput("editing")?.musicBed ?? null,
            musicNotes: stageOutput("editing")?.musicNotes ?? null,
          },
          studioExecution: Object.fromEntries(
            detail.stages
              .filter((stage) => stage.type === "scene_production")
              .flatMap((stage) =>
                Object.entries((stage.output?.studioExecution as Record<string, unknown>) ?? {}),
              ),
          ),
          quality: {
            outcome: stageOutput("quality_check")?.outcome ?? null,
            warnings: stageOutput("quality_check")?.warnings ?? [],
            repairHints: stageOutput("quality_check")?.repairHints ?? [],
            fidelity: stageOutput("quality_check")?.fidelity ?? null,
            vision: stageOutput("quality_check")?.vision ?? null,
            checks: (Array.isArray(stageOutput("quality_check")?.checks)
              ? (stageOutput("quality_check")?.checks as Array<Record<string, unknown>>)
              : []
            ).map((check) => ({
              name: check.name,
              status: check.status,
              ok: check.ok,
              severity: check.severity,
              category: check.category ?? null,
              detail: check.detail,
            })),
            timing: stageOutput("quality_check")?.timing ?? null,
            audio: stageOutput("quality_check")?.audio ?? null,
            visual: stageOutput("quality_check")?.visual ?? null,
          },
          events: detail.events.slice(-40).map((event) => ({
            at: event.createdAt,
            level: event.level,
            type: event.type,
            message: event.message,
          })),
          deliverables: run.deliverables,
          videoUrl: detail.videoUrl,
          videoAssetId: stageOutput("delivery")?.videoAssetId ?? null,
          totalCostUsd: detail.totalCostUsd,
          usage: detail.usage,
          cost: detail.cost,
          totalDurationMs: detail.totalDurationMs,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "visual-failure-demo") {
    const service = await import("@/lib/browser-studio/service");
    const agent = await import("@/lib/browser-studio/agent");
    const created = await service.createStudioProjectFromTemplate(db, {
      workspaceId,
      userId,
      name: "Visual failure demo — deliberately blank scene",
      templateId: "stick-figure",
      durationSeconds: 4,
      queuePreview: false,
    });
    const broken = await service.createStudioVersion(db, {
      workspaceId,
      userId,
      projectId: created.projectId,
      parentVersionId: created.versionId,
      files: {
        html: '<div id="stage" aria-hidden="true"></div>',
        css: "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#020617}#stage{width:100%;height:100%}",
        js: "STUDIO.onFrame(function () {});",
      },
      label: "Deliberately broken: blank static scene",
      source: "manual",
      title: "Deliberately blank scene",
      subtitle: "visual failure injection",
      packages: [],
      data: {},
      durationSeconds: 4,
      width: 1920,
      height: 1080,
      fps: 30,
      queuePreview: false,
    });
    const before = await service.inspectStudioVersion(db, {
      workspaceId,
      versionId: broken.id,
      force: true,
      timeoutMs: 180000,
    });
    await service.setStudioControlMode(db, {
      workspaceId,
      projectId: created.projectId,
      mode: "ai",
    });
    const repaired = await agent.runBrowserStudioAgent(db, {
      workspaceId,
      userId,
      mode: "edit",
      projectId: created.projectId,
      baseVersionId: broken.id,
      prompt:
        "Repair this blank scene. Create a complete, visible 4-second kinetic typography animation: a bold headline 'HABITS COMPOUND' with supporting line 'One percent better, every day', a warm orange/cream palette, an animated underline and floating accent shapes. The opening frame must already show a visible composition; the headline lands by ~0.7s; the closing frame must show the finished message. Text must stay fully inside the frame with safe margins. Motion must visibly progress across the full 4 seconds; no blank frames, no static poster.",
      maxRepairs: 2,
      renderFinal: false,
    });
    const after = await service.inspectStudioVersion(db, {
      workspaceId,
      versionId: repaired.versionId,
      force: true,
      timeoutMs: 180000,
    });
    console.log(
      JSON.stringify(
        {
          action: "visual-failure-demo",
          projectId: created.projectId,
          originalVersionId: created.versionId,
          brokenVersionId: broken.id,
          before: {
            ok: before.diagnostics.ok,
            kind: before.diagnostics.kind,
            summary: before.diagnostics.summary,
            defects: before.diagnostics.defects,
            motion: before.diagnostics.motion,
            frames: Array.isArray(before.diagnostics.frames)
              ? before.diagnostics.frames.map((frame) => ({
                  frame: frame.frame,
                  ratio: frame.ratio,
                  nonBlank: frame.nonBlank,
                  diffFromPrevious: frame.diffFromPrevious,
                  ok: frame.ok,
                  storagePath: frame.storagePath,
                }))
              : [],
          },
          repaired: {
            versionId: repaired.versionId,
            agentRunId: repaired.agentRunId,
            inspections: repaired.inspections,
            repairs: repaired.repairs,
            report: repaired.report,
            afterDiagnostics: {
              ok: after.diagnostics.ok,
              kind: after.diagnostics.kind,
              summary: after.diagnostics.summary,
              defects: after.diagnostics.defects,
              motion: after.diagnostics.motion,
              text: after.diagnostics.text,
              frames: Array.isArray(after.diagnostics.frames)
                ? after.diagnostics.frames.map((frame) => ({
                    frame: frame.frame,
                    ratio: frame.ratio,
                    nonBlank: frame.nonBlank,
                    meanLuma: frame.meanLuma,
                    lumaStdDev: frame.lumaStdDev,
                    diffFromPrevious: frame.diffFromPrevious,
                    storagePath: frame.storagePath,
                    ok: frame.ok,
                  }))
                : [],
            },
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  throw new Error(`Unknown command: ${command ?? "(none)"}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
