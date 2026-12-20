import { hasRoleAtLeast } from "@imagineer/shared";
import { Cable, ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { latestJobs, listConnectors } from "@/lib/connectors/service";
import { createClient } from "@/lib/supabase/server";
import { getViewerContext } from "@/lib/tenant";
import {
  AddConnectorForm,
  ConnectorAdminActions,
  ConnectorStatusBadge,
  SaveImageForm,
  ToolRunner,
} from "./_components/connectors-ui";
import { Batch1PresetForm } from "./_components/batch1-preset-form";

export const metadata: Metadata = { title: "Connectors" };
// Connector actions only enqueue jobs; the worker does the long-running work.
export const maxDuration = 60;

export default async function ConnectorsPage() {
  const viewer = await getViewerContext();
  const workspace = viewer.activeWorkspace;
  if (!workspace) {
    return (
      <>
        <PageHeader title="Connectors" description="Connect external tools over MCP." />
        <EmptyState
          icon={Cable}
          title="No workspace available"
          description="Sign in with Supabase configured to add connectors."
        />
      </>
    );
  }
  const db = await createClient();
  const [connectors, jobs] = await Promise.all([
    listConnectors(db, workspace.id),
    latestJobs(db, workspace.id),
  ]);
  const canAdmin = hasRoleAtLeast(workspace.role, "admin");

  const outputPaths = jobs.flatMap((job) => [
    ...job.images.map((image) => image.path),
    ...job.files.map((file) => file.path),
  ]);
  const signed =
    outputPaths.length > 0
      ? ((await db.storage.from("connectors").createSignedUrls(outputPaths, 3600)).data ?? [])
      : [];
  const urlByPath = new Map(signed.map((entry) => [entry.path, entry.signedUrl]));

  return (
    <>
      <PageHeader
        title="Connectors"
        description="Add any MCP server (Blender, asset tools, custom APIs). Tool calls run on the render worker; outputs can be saved to the asset library and used in a render."
      />

      <Card className="border-warning/30 bg-warning/10">
        <CardContent className="flex items-start gap-3 py-4">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="text-sm">
            <p className="font-medium text-foreground">
              Connectors can run commands on the render worker host.
            </p>
            <p className="mt-1 text-muted">
              Only workspace admins can add, enable or run connectors. Secrets are never stored: use{" "}
              <span className="font-mono">{"${ENV:NAME}"}</span> placeholders and set the values in
              the worker environment. The web app never executes connector code.
            </p>
          </div>
        </CardContent>
      </Card>

      {canAdmin ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Add a connector</CardTitle>
            <CardDescription>
              Register an MCP server, discover its tools, then call them. Example: Blender MCP
              (stdio, command <span className="font-mono">uvx</span>, args{" "}
              <span className="font-mono">blender-mcp</span>).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AddConnectorForm />
          </CardContent>
        </Card>
      ) : (
        <p className="mt-6 rounded-lg border border-border px-4 py-3 text-sm text-subtle">
          You can view connectors and activity. Ask an admin for access to add or run them.
        </p>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Batch 1 integration bridge</CardTitle>
          <CardDescription>
            The worker-hosted MCP bridge for Hermes Agent, CLI-Anything (Blender), Baku and Rigby2D.
            It runs through the same trusted connector queue — no new job system or storage bucket.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm text-muted">
          <p>
            Install the backends with{" "}
            <span className="font-mono">bash scripts/setup-batch1.sh</span>, then set the worker
            environment variables shown below and add the preset once. After adding, run{" "}
            <strong>Discover tools</strong>, then call{" "}
            <span className="font-mono">cli_anything_status</span>,{" "}
            <span className="font-mono">cli_anything_blender_preview</span>,{" "}
            <span className="font-mono">hermes_run</span>,{" "}
            <span className="font-mono">baku_status</span>,{" "}
            <span className="font-mono">rigby2d_status</span>,{" "}
            <span className="font-mono">rigby2d_character</span> or{" "}
            <span className="font-mono">rigby2d_run</span> from the tool runner. Hermes routing uses
            the API Hub credential selected by <span className="font-mono">workspaceId</span> and
            requires <span className="font-mono">CREDENTIALS_ENCRYPTION_KEYS</span> on the worker.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-border p-4">
              <p className="font-semibold text-foreground">Imagineer Batch 1 Bridge (stdio)</p>
              <p className="mt-1 text-xs text-subtle">
                Exposes hermes_run, cli_anything_status, cli_anything_run,
                cli_anything_blender_preview, baku_status, baku_run, rigby2d_status,
                rigby2d_character, rigby2d_run and batch1_status.
              </p>
              <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-raised p-3 text-[11px] leading-relaxed text-foreground">{`BATCH1_BRIDGE_COMMAND=<worker>/services/render-worker/node_modules/.bin/tsx
BATCH1_BRIDGE_SCRIPT=<repo>/services/batch1-bridge/src/index.ts
IMAGINEER_REPO_ROOT=<repo>`}</pre>
              {canAdmin ? (
                <div className="mt-3">
                  <Batch1PresetForm
                    name="Imagineer Batch 1 Bridge"
                    description="MCP bridge for Hermes Agent, CLI-Anything (Blender) and Baku (headless Blender, supported workers only)."
                    command={"${ENV:BATCH1_BRIDGE_COMMAND}"}
                    args={["${ENV:BATCH1_BRIDGE_SCRIPT}"]}
                    env={{
                      IMAGINEER_REPO_ROOT: "${ENV:IMAGINEER_REPO_ROOT}",
                      BATCH1_BRIDGE_COMMAND: "${ENV:BATCH1_BRIDGE_COMMAND}",
                      BATCH1_BRIDGE_SCRIPT: "${ENV:BATCH1_BRIDGE_SCRIPT}",
                    }}
                    buttonLabel="Add Batch 1 bridge preset"
                  />
                </div>
              ) : (
                <p className="mt-3 text-xs text-subtle">An admin can add this preset.</p>
              )}
            </div>
            <div className="rounded-2xl border border-border p-4">
              <p className="font-semibold text-foreground">Baku MCP (optional)</p>
              <p className="mt-1 text-xs text-subtle">
                Available only on a worker whose platform Baku supports (Linux x86_64, macOS Apple
                Silicon, Windows x64) with the signed <span className="font-mono">ba</span> release
                installed. Do not vendor Baku; it is GPL-3.0-or-later and runs as an external
                process.
              </p>
              <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-raised p-3 text-[11px] leading-relaxed text-foreground">{`IMAGINEER_BAKU_BIN=<install>/current/bin/ba
IMAGINEER_BAKU_RUNTIME_DIR=<repo>/.tools/baku-runtime
IMAGINEER_BAKU_GPU=0`}</pre>
              {canAdmin ? (
                <div className="mt-3">
                  <Batch1PresetForm
                    name="Baku MCP"
                    description="Headless Blender 5.3 scene production via Baku MCP (external GPL tool, supported worker platforms only)."
                    command={"${ENV:IMAGINEER_BAKU_BIN}"}
                    args={["mcp", "--session", "imagineer"]}
                    env={{
                      BAKU_RUNTIME_DIR: "${ENV:IMAGINEER_BAKU_RUNTIME_DIR}",
                      BAKU_GPU: "${ENV:IMAGINEER_BAKU_GPU}",
                    }}
                    buttonLabel="Add Baku MCP preset"
                  />
                </div>
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Batch 2 character animation (Rigby2D)</CardTitle>
          <CardDescription>
            Rigby2D (MIT OR Apache-2.0) is a worker-hosted 2D skeletal character animation engine:
            rig, keyframe and export original characters to sprite sheets, skeleton/atlas data or
            Defold models. It runs through the production capability{" "}
            <span className="font-mono">rigby2d.animate</span>; no Rigby2D editor is embedded.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm text-muted">
          <p>
            The CLI, core and MCP tools are vendored at{" "}
            <span className="font-mono">vendor/batch2/rigby2d</span>. The demo characters (NILA /
            Rigbytron) are under a separate demo licence and are not used or distributed; generated
            characters are original. The optional <span className="font-mono">rigby render</span>{" "}
            video path needs Playwright + FFmpeg on the worker — sprite sheets, validation and
            skeleton exports need no npm install.
          </p>
          <div className="rounded-2xl border border-border p-4">
            <p className="font-semibold text-foreground">Rigby2D MCP (stdio)</p>
            <p className="mt-1 text-xs text-subtle">
              Exposes Rigby2D&apos;s own MCP tools (inspect_project, describe_rig, add_bone,
              set_bone_key, add_animation, retarget_animation, lip_sync, export_sprite_sheet, …)
              confined to the given workspace root.
            </p>
            <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-raised p-3 text-[11px] leading-relaxed text-foreground">{`RIGBY2D_NODE=<path to Node >= 20>
IMAGINEER_RIGBY2D_MCP=<repo>/vendor/batch2/rigby2d/src/mcp/server.js
IMAGINEER_RIGBY2D_ROOT=<repo>/.tools/agent-workspaces/shared`}</pre>
            {canAdmin ? (
              <div className="mt-3">
                <Batch1PresetForm
                  name="Rigby2D MCP"
                  description="2D skeletal character animation with Rigby2D: rig/animate tools confined to an isolated workspace root."
                  command={"${ENV:RIGBY2D_NODE}"}
                  args={["${ENV:IMAGINEER_RIGBY2D_MCP}", "--root", "${ENV:IMAGINEER_RIGBY2D_ROOT}"]}
                  env={{
                    IMAGINEER_RIGBY2D_ROOT: "${ENV:IMAGINEER_RIGBY2D_ROOT}",
                    IMAGINEER_RIGBY2D_MCP: "${ENV:IMAGINEER_RIGBY2D_MCP}",
                  }}
                  buttonLabel="Add Rigby2D MCP preset"
                />
              </div>
            ) : (
              <p className="mt-3 text-xs text-subtle">An admin can add this preset.</p>
            )}
          </div>
        </CardContent>
      </Card>

      <section className="mt-8 flex flex-col gap-3" aria-label="Connectors">
        <h2 className="text-sm font-semibold text-muted">Connectors</h2>
        {connectors.length === 0 ? (
          <EmptyState
            icon={Cable}
            title="No connectors yet"
            description={canAdmin ? "Add one above to get started." : "An admin can add one."}
          />
        ) : (
          connectors.map((connector) => {
            const config = connector.config as Record<string, unknown>;
            const summary =
              connector.kind === "mcp_stdio"
                ? [config.command, ...(Array.isArray(config.args) ? (config.args as string[]) : [])]
                    .filter(Boolean)
                    .join(" ")
                : String(config.url ?? "");
            return (
              <Card key={connector.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle>{connector.name}</CardTitle>
                    <Badge tone="neutral">
                      {connector.kind === "mcp_stdio" ? "stdio" : "HTTP"}
                    </Badge>
                    <ConnectorStatusBadge status={connector.status} />
                    {!connector.enabled && <Badge tone="warning">disabled</Badge>}
                  </div>
                  {connector.description && (
                    <CardDescription>{connector.description}</CardDescription>
                  )}
                  <p className="truncate font-mono text-xs text-subtle">{summary}</p>
                  {connector.lastError && (
                    <p className="text-xs text-warning">{connector.lastError}</p>
                  )}
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {canAdmin && (
                    <ConnectorAdminActions connectorId={connector.id} enabled={connector.enabled} />
                  )}
                  {connector.tools.length === 0 ? (
                    <p className="text-sm text-subtle">
                      {connector.status === "untested"
                        ? "Discover tools to verify this connector."
                        : "No tools discovered yet."}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs font-semibold text-muted">
                        {connector.tools.length} tool{connector.tools.length === 1 ? "" : "s"}
                      </p>
                      {canAdmin ? (
                        connector.tools.map((tool) => (
                          <ToolRunner
                            key={tool.name}
                            connectorId={connector.id}
                            toolName={tool.name}
                            description={tool.description}
                          />
                        ))
                      ) : (
                        <ul className="flex flex-wrap gap-1.5">
                          {connector.tools.map((tool) => (
                            <li key={tool.name}>
                              <Badge tone="neutral">{tool.name}</Badge>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })
        )}
      </section>

      <section className="mt-8 flex flex-col gap-3" aria-label="Connector activity">
        <h2 className="text-sm font-semibold text-muted">Recent calls</h2>
        {jobs.length === 0 ? (
          <EmptyState
            icon={Cable}
            title="No connector activity yet"
            description="Discover a connector or run a tool."
          />
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {jobs.map((job) => (
                <li key={job.id} className="flex flex-col gap-3 px-5 py-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge
                      tone={
                        job.status === "succeeded"
                          ? "success"
                          : job.status === "failed"
                            ? "warning"
                            : "purple"
                      }
                    >
                      {job.status}
                    </Badge>
                    <span className="font-mono text-xs">{job.toolName ?? job.kind}</span>
                    {job.isError && <Badge tone="warning">tool reported an error</Badge>}
                    <span className="text-xs text-subtle">
                      {new Date(job.createdAt).toLocaleString()}
                    </span>
                  </div>
                  {job.error && <p className="text-xs text-warning">{job.error}</p>}
                  {job.text && (
                    <pre className="max-h-64 overflow-auto rounded-[14px] p-3 text-xs whitespace-pre-wrap text-muted neo-field">
                      {job.text}
                    </pre>
                  )}
                  {job.images.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {job.images.map((image) => {
                        const url = urlByPath.get(image.path);
                        return (
                          <div key={image.path} className="flex flex-col gap-1.5">
                            {url ? (
                              // eslint-disable-next-line @next/next/no-img-element -- short-lived signed storage URL
                              <img
                                src={url}
                                alt={image.name}
                                className="aspect-video w-full rounded-md border border-border object-cover"
                              />
                            ) : (
                              <div className="aspect-video w-full rounded-md bg-surface-raised" />
                            )}
                            {canAdmin && (
                              <SaveImageForm
                                jobId={job.id}
                                path={image.path}
                                name={`${job.toolName ?? "Connector"} output`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {job.files.length > 0 && (
                    <ul className="flex flex-wrap gap-2 text-xs">
                      {job.files.map((file) => {
                        const url = urlByPath.get(file.path);
                        return (
                          <li key={file.path}>
                            {url ? (
                              <a className="text-orange-600 underline" href={url}>
                                {file.name}
                              </a>
                            ) : (
                              file.name
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
    </>
  );
}
