/**
 * Imagineer Labs — Batch 1 MCP bridge.
 *
 * A stdio MCP server executed by the trusted render worker through the existing
 * Connectors infrastructure. It exposes three local backends to agents:
 *   - Hermes Agent (autonomous task runtime, API Hub credentials)
 *   - CLI-Anything harnesses (application automation; Blender installed)
 *   - Baku (headless Blender CLI, when the host is supported and ba is installed)
 *
 * The bridge never exposes arbitrary shell access: it spawns allowlisted
 * binaries with argument validation, isolated workspaces/HOME, sanitized env,
 * wall-clock timeouts and bounded outputs. Files returned as binary MCP content
 * are uploaded by the existing connector worker to the private `connectors`
 * bucket and can be imported into Assets.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bakuStatus,
  buildDefaultRigby2dCharacter,
  cliAnythingCatalog,
  cliAnythingStatus,
  defaultAgentWorkspaceRoot,
  defaultRepoRoot,
  hermesStatus,
  listArtifacts,
  readArtifactData,
  resolveHubCredential,
  rigby2dStatus,
  runRigby2d,
  runBaku,
  runCliAnything,
  runCliAnythingBlenderPreview,
  runHermesTask,
  type ArtifactWithData,
} from "@imagineer/agent-tools";

const VERSION = "1.0.0";
const SELF_DIR = dirname(fileURLToPath(import.meta.url));

function ensureRepoRoot(): string | null {
  if (!process.env.IMAGINEER_REPO_ROOT) {
    // services/batch1-bridge/src/index.ts → repo root
    const derived = resolve(SELF_DIR, "..", "..", "..");
    process.env.IMAGINEER_REPO_ROOT = derived;
  }
  return defaultRepoRoot();
}

ensureRepoRoot();

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

function workspacePath(slug: string): string {
  const base = join(defaultAgentWorkspaceRoot(), "shared");
  if (!slug || !SLUG.test(slug)) {
    throw new Error("workspace must be 1-40 letters, digits, dots, underscores or hyphens.");
  }
  return join(base, slug);
}

async function workspaceDir(
  input: Record<string, unknown>,
): Promise<{ dir: string; slug: string }> {
  const raw = input.workspace;
  const slug = typeof raw === "string" && raw.trim() ? raw.trim() : `p${process.pid}`;
  const dir = workspacePath(slug);
  await mkdir(dir, { recursive: true });
  return { dir, slug };
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summaryWithoutData(artifacts: Array<{ dataBase64?: string } & Record<string, unknown>>) {
  return artifacts.map((artifact) => {
    const rest = { ...artifact };
    delete rest.dataBase64;
    return rest;
  });
}

async function toolResult(
  payload: Record<string, unknown>,
  artifacts: ArtifactWithData[],
  isError = false,
): Promise<CallToolResult> {
  const content: CallToolResult["content"] = [];
  for (const artifact of artifacts) {
    if (!artifact.dataBase64) continue;
    if (artifact.mimeType.startsWith("image/")) {
      content.push({
        type: "image",
        data: artifact.dataBase64,
        mimeType: artifact.mimeType,
      });
    } else {
      content.push({
        type: "resource",
        resource: {
          uri: `file://${artifact.absolutePath}`,
          mimeType: artifact.mimeType,
          blob: artifact.dataBase64,
        },
      });
    }
  }
  content.unshift({
    type: "text",
    text: JSON.stringify(
      {
        ...payload,
        artifacts: summaryWithoutData(artifacts as unknown as Array<Record<string, unknown>>),
      },
      null,
      2,
    ),
  });
  return { content, isError };
}

const TOOLS: Tool[] = [
  {
    name: "batch1_status",
    description:
      "Report live availability, versions and licence/requirements for Hermes Agent, CLI-Anything harnesses and Baku on the worker host.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "hermes_run",
    description:
      "Run Hermes Agent (autonomous coding/research/creative/automation agent) on a task in an isolated workspace, using an API Hub LLM credential. Returns the final answer, tool-call summary, token usage, session id and any generated files. Requires workspaceId or credentialId.",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task prompt for Hermes." },
        mode: { type: "string", enum: ["research", "coding", "creative", "automation"] },
        workspaceId: {
          type: "string",
          description: "Workspace whose API Hub LLM connection should be used.",
        },
        credentialId: { type: "string", description: "Optional explicit API Hub credential id." },
        model: { type: "string", description: "Optional model id override." },
        workspace: { type: "string", description: "Shared workspace slug for iterative runs." },
        sessionId: { type: "string", description: "Resume a previous Hermes session id." },
        timeoutSec: { type: "number", minimum: 5, maximum: 3600 },
        maxTurns: { type: "number", minimum: 1, maximum: 100 },
        toolsets: {
          type: "array",
          items: { type: "string" },
          description: "Restrict Hermes toolsets.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "cli_anything_status",
    description:
      "Discover approved CLI-Anything harnesses and their live application availability.",
    inputSchema: {
      type: "object",
      properties: { harness: { type: "string", default: "blender" } },
      additionalProperties: false,
    },
  },
  {
    name: "cli_anything_run",
    description:
      "Run one allowlisted CLI-Anything command (e.g. Blender harness) in an isolated workspace. Arguments are passed without a shell; paths must stay inside the workspace. Use a shared workspace slug for multi-step scene building.",
    inputSchema: {
      type: "object",
      required: ["args"],
      properties: {
        harness: { type: "string", default: "blender" },
        args: {
          type: "array",
          items: { type: "string" },
          description:
            "CLI arguments, e.g. ['--json','--project','scene.blend-cli.json','scene','info'].",
        },
        workspace: { type: "string", description: "Shared workspace slug." },
        timeoutSec: { type: "number", minimum: 5, maximum: 3600 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "cli_anything_blender_preview",
    description:
      "Build a small Blender scene with the CLI-Anything harness (cube, material, sun, camera) and render a preview PNG with headless Blender CYCLES. This is the portable path on headless hosts where the harness EEVEE/Workbench preview crashes. Returns the generated PNG plus scene JSON.",
    inputSchema: {
      type: "object",
      properties: {
        width: { type: "number", minimum: 64, maximum: 2048, default: 480 },
        height: { type: "number", minimum: 64, maximum: 2048, default: 270 },
        samples: { type: "number", minimum: 1, maximum: 128, default: 8 },
        name: { type: "string" },
        workspace: { type: "string", description: "Shared workspace slug." },
        timeoutSec: { type: "number", minimum: 10, maximum: 3600, default: 180 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "baku_status",
    description:
      "Report Baku availability, platform support, version and licence (GPL-3.0-or-later external tool).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "rigby2d_status",
    description:
      "Report Rigby2D (2D skeletal character animation engine) availability, CLI path, Node/FFmpeg support and whether optional video rendering is installed.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "rigby2d_run",
    description:
      "Run an allowlisted Rigby2D CLI command (inspect, validate, convert, export, call MCP tools, rig, animation, pose, run, render) in an isolated workspace. Paths must stay inside the workspace. Use command='call' with args ['add_bone', JSON] etc. to author rigs and animations; export spritesheet/skeleton/Defold outputs.",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        command: {
          type: "string",
          enum: [
            "inspect",
            "rig",
            "animation",
            "pose",
            "validate",
            "convert",
            "export",
            "run",
            "render",
            "tools",
            "call",
          ],
        },
        args: { type: "array", items: { type: "string" } },
        workspace: { type: "string", description: "Shared workspace slug." },
        timeoutSec: { type: "number", minimum: 5, maximum: 3600 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "rigby2d_character",
    description:
      "Generate an original Rigby2D character work file (.rigby) with idle and wave animations in the workspace, then optionally validate/export it via rigby2d_run. Useful for quick character test scenes.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Character/file name (default nova)." },
        accent: { type: "string", description: "Accent hex colour (default #ff7a1a)." },
        skin: { type: "string", description: "Skin hex colour (default #ffd9bf)." },
        workspace: { type: "string", description: "Shared workspace slug." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "baku_run",
    description:
      "Run an allowlisted Baku CLI command (session.reset/open/save/shutdown, script.run, render.frame/sequence/contact_sheet, job.wait/cancel, snapshot.*) in an isolated workspace. Example: reset a scene, render a preview, save the .blend and shut down the session.",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        command: { type: "string" },
        params: { type: "object", additionalProperties: true },
        session: { type: "string" },
        workspace: { type: "string", description: "Shared workspace slug." },
        timeoutSec: { type: "number", minimum: 5, maximum: 3600 },
      },
      additionalProperties: false,
    },
  },
];

const server = new Server(
  { name: "imagineer-batch1-bridge", version: VERSION },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const rawArgs = (request.params.arguments ?? {}) as Record<string, unknown>;
  try {
    if (name === "batch1_status") {
      const [hermes, catalog, baku, rigby2d] = await Promise.all([
        hermesStatus(),
        cliAnythingCatalog(),
        bakuStatus(),
        rigby2dStatus(),
      ]);
      return await toolResult(
        {
          status: "ok",
          generatedAt: new Date().toISOString(),
          hermes,
          cliAnything: catalog,
          baku,
          rigby2d,
        },
        [],
      );
    }

    if (name === "hermes_run") {
      const task = typeof rawArgs.task === "string" ? rawArgs.task.trim() : "";
      if (!task)
        return await toolResult({ status: "failed", error: "task is required." }, [], true);
      const workspaceId = typeof rawArgs.workspaceId === "string" ? rawArgs.workspaceId : undefined;
      const credentialId =
        typeof rawArgs.credentialId === "string" ? rawArgs.credentialId : undefined;
      if (!workspaceId && !credentialId) {
        return await toolResult(
          {
            status: "failed",
            error: "workspaceId or credentialId is required to route an API Hub LLM credential.",
          },
          [],
          true,
        );
      }
      const credential = await resolveHubCredential({
        workspaceId,
        credentialId,
        model: typeof rawArgs.model === "string" ? rawArgs.model : undefined,
      });
      const { dir } = await workspaceDir(rawArgs);
      // Hermes can call this same bridge for CLI-Anything/Baku. We only add the
      // self reference when the worker env provides the launch command/script.
      const selfCommand = process.env.BATCH1_BRIDGE_COMMAND;
      const selfScript = process.env.BATCH1_BRIDGE_SCRIPT;
      const mcpServers =
        selfCommand && selfScript
          ? {
              imagineer: {
                command: selfCommand,
                args: [selfScript],
                env: {
                  IMAGINEER_REPO_ROOT: process.env.IMAGINEER_REPO_ROOT ?? "",
                  BATCH1_BRIDGE_COMMAND: selfCommand,
                  BATCH1_BRIDGE_SCRIPT: selfScript,
                } as Record<string, string>,
              },
            }
          : undefined;
      const timeoutSec = Number(rawArgs.timeoutSec ?? 180);
      const result = await runHermesTask({
        task,
        mode:
          rawArgs.mode === "research" ||
          rawArgs.mode === "coding" ||
          rawArgs.mode === "creative" ||
          rawArgs.mode === "automation"
            ? rawArgs.mode
            : "automation",
        credentials: {
          provider: credential.provider,
          baseUrl: credential.baseUrl,
          apiKey: credential.apiKey,
          model: credential.model,
        },
        timeoutMs: Number.isFinite(timeoutSec) ? timeoutSec * 1000 : 180_000,
        maxTurns: typeof rawArgs.maxTurns === "number" ? rawArgs.maxTurns : undefined,
        toolsets: Array.isArray(rawArgs.toolsets)
          ? rawArgs.toolsets.filter((item): item is string => typeof item === "string")
          : undefined,
        sessionId: typeof rawArgs.sessionId === "string" ? rawArgs.sessionId : undefined,
        workDir: dir,
        mcpServers,
        includeArtifactData: true,
      });
      return await toolResult(
        {
          status: result.status,
          mocked: result.mocked,
          sessionId: result.sessionId,
          text: result.text,
          usage: result.usage,
          toolCalls: result.toolCalls,
          durationMs: result.durationMs,
          model: credential.model,
          provider: credential.provider,
          credentialId: credential.credentialId,
          workspace: result.workspace,
          error: result.error,
        },
        result.artifacts as ArtifactWithData[],
        result.status !== "succeeded",
      );
    }

    if (name === "cli_anything_status") {
      const harness = typeof rawArgs.harness === "string" ? rawArgs.harness : "blender";
      const status = await cliAnythingStatus(harness);
      return await toolResult({ status: "ok", harness: status }, []);
    }

    if (name === "cli_anything_run") {
      const args = Array.isArray(rawArgs.args)
        ? rawArgs.args.filter((item): item is string => typeof item === "string")
        : [];
      if (args.length === 0) {
        return await toolResult(
          { status: "failed", error: "args must be a non-empty string array." },
          [],
          true,
        );
      }
      const { dir } = await workspaceDir(rawArgs);
      const timeoutSec = Number(rawArgs.timeoutSec ?? 180);
      const result = await runCliAnything({
        harness: typeof rawArgs.harness === "string" ? rawArgs.harness : "blender",
        args,
        timeoutMs: Number.isFinite(timeoutSec) ? timeoutSec * 1000 : 180_000,
        workDir: dir,
        includeArtifactData: true,
      });
      return await toolResult(
        {
          status: result.status,
          harness: result.harness,
          app: result.app,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          durationMs: result.durationMs,
          command: result.command,
          workspace: result.workspace,
          error: result.error,
        },
        result.artifacts as ArtifactWithData[],
        result.status !== "succeeded",
      );
    }

    if (name === "cli_anything_blender_preview") {
      const { dir } = await workspaceDir(rawArgs);
      const timeoutSec = Number(rawArgs.timeoutSec ?? 180);
      const result = await runCliAnythingBlenderPreview({
        workDir: dir,
        width: typeof rawArgs.width === "number" ? rawArgs.width : 480,
        height: typeof rawArgs.height === "number" ? rawArgs.height : 270,
        samples: typeof rawArgs.samples === "number" ? rawArgs.samples : 8,
        name: typeof rawArgs.name === "string" ? rawArgs.name : "Imagineer Scene",
        timeoutMs: Number.isFinite(timeoutSec) ? timeoutSec * 1000 : 180_000,
        includeArtifactData: true,
      });
      return await toolResult(
        {
          status: result.status,
          steps: result.steps,
          render: result.render,
          durationMs: result.durationMs,
          workspace: result.workspace,
          error: result.error,
        },
        result.artifacts as ArtifactWithData[],
        result.status !== "succeeded",
      );
    }

    if (name === "baku_status") {
      const status = await bakuStatus();
      return await toolResult({ status: "ok", baku: status }, []);
    }

    if (name === "rigby2d_status") {
      return await toolResult({ status: "ok", rigby2d: await rigby2dStatus() }, []);
    }

    if (name === "rigby2d_character") {
      const { dir } = await workspaceDir(rawArgs);
      const built = buildDefaultRigby2dCharacter({
        name: typeof rawArgs.name === "string" ? rawArgs.name : undefined,
        accent: typeof rawArgs.accent === "string" ? rawArgs.accent : undefined,
        skin: typeof rawArgs.skin === "string" ? rawArgs.skin : undefined,
      });
      const fileName = `${(typeof rawArgs.name === "string" && rawArgs.name.trim()) || "nova"}.rigby`;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(dir, fileName), built.bytes);
      const artifacts = await readArtifactData(await listArtifacts(dir));
      return await toolResult(
        {
          status: "ok",
          function: "rigby2d_character",
          file: fileName,
          images: built.images,
          doc: built.doc,
          workspace: dir,
        },
        artifacts as ArtifactWithData[],
      );
    }

    if (name === "rigby2d_run") {
      const command = typeof rawArgs.command === "string" ? rawArgs.command : "";
      if (!command) {
        return await toolResult({ status: "failed", error: "command is required." }, [], true);
      }
      const args = Array.isArray(rawArgs.args)
        ? rawArgs.args.filter((item): item is string => typeof item === "string")
        : [];
      const { dir } = await workspaceDir(rawArgs);
      const timeoutSec = Number(rawArgs.timeoutSec ?? 180);
      const result = await runRigby2d({
        command: command as Parameters<typeof runRigby2d>[0]["command"],
        args,
        workDir: dir,
        timeoutMs: Number.isFinite(timeoutSec) ? timeoutSec * 1000 : 180_000,
      });
      const artifacts = await readArtifactData(await listArtifacts(dir));
      return await toolResult(
        {
          status: result.exitCode === 0 ? "succeeded" : "failed",
          command: result.command,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
          parsed: result.parsedJson,
          stdout: result.stdout,
          stderr: result.stderr,
          workspace: dir,
        },
        artifacts as ArtifactWithData[],
        result.exitCode !== 0,
      );
    }

    if (name === "baku_run") {
      const command = typeof rawArgs.command === "string" ? rawArgs.command : "";
      const params =
        rawArgs.params && typeof rawArgs.params === "object" && !Array.isArray(rawArgs.params)
          ? (rawArgs.params as Record<string, unknown>)
          : {};
      const { dir } = await workspaceDir(rawArgs);
      const timeoutSec = Number(rawArgs.timeoutSec ?? 300);
      const result = await runBaku({
        command: command as Parameters<typeof runBaku>[0]["command"],
        params,
        session: typeof rawArgs.session === "string" ? rawArgs.session : undefined,
        timeoutMs: Number.isFinite(timeoutSec) ? timeoutSec * 1000 : 300_000,
        workDir: dir,
        includeArtifactData: true,
      });
      return await toolResult(
        {
          status: result.status,
          command: result.command,
          session: result.session,
          exitCode: result.exitCode,
          parsed: result.parsed,
          stdout: result.stdout,
          stderr: result.stderr,
          durationMs: result.durationMs,
          workspace: result.workspace,
          error: result.error,
        },
        result.artifacts as ArtifactWithData[],
        result.status !== "succeeded",
      );
    }

    return await toolResult({ status: "failed", error: `Unknown tool: ${name}` }, [], true);
  } catch (error) {
    return await toolResult({ status: "failed", error: failure(error) }, [], true);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(
  JSON.stringify({
    event: "batch1-bridge.started",
    version: VERSION,
    repoRoot: process.env.IMAGINEER_REPO_ROOT ?? null,
  }),
);
