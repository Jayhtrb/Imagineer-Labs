import { beforeEach, describe, expect, it, vi } from "vitest";

const completeStructured = vi.fn();
vi.mock("@/lib/production/llm", () => ({
  completeStructured: (...args: unknown[]) => completeStructured(...args),
}));

const createStudioVersion = vi.fn();
const getStudioProject = vi.fn();
const inspectStudioVersion = vi.fn();
const renderStudioVersionClip = vi.fn();
vi.mock("./service", () => ({
  createStudioVersion: (...args: unknown[]) => createStudioVersion(...args),
  getStudioProject: (...args: unknown[]) => getStudioProject(...args),
  inspectStudioVersion: (...args: unknown[]) => inspectStudioVersion(...args),
  renderStudioVersionClip: (...args: unknown[]) => renderStudioVersionClip(...args),
}));

import { runBrowserStudioAgent } from "./agent";

function fakeDb() {
  let table = "";
  const chain: Record<string, unknown> = {};
  const single = async () => {
    if (table === "browser_studio_agent_runs") return { data: { id: "agent-run-1" }, error: null };
    return { data: { id: "project-1" }, error: null };
  };
  Object.assign(chain, {
    insert: () => chain,
    update: () => chain,
    select: () => chain,
    eq: () => chain,
    single,
    then: (resolve: (value: unknown) => void) => resolve({ data: null, error: null }),
  });
  return {
    from: (name: string) => {
      table = name;
      return chain;
    },
  };
}

const validFiles = {
  html: '<main id="stage"><h1>Test</h1></main>',
  css: "#stage{background:#111;color:#fff}",
  js: 'STUDIO.onFrame(function(seconds){ document.getElementById("stage").style.opacity = String(1); });',
};
const brokenFiles = {
  html: '<main id="stage"><h1>Test</h1></main>',
  css: "#stage{background:#111;color:#fff}",
  js: 'throw new Error("boom");',
};

const usage = {
  usage: [
    {
      provider: "test",
      model: "test-model",
      operation: "browser_studio.generate",
      unit: "tokens",
      input: 10,
      output: 20,
      costUsd: null,
    },
  ],
  costUsd: null,
  provider: "test",
  model: "test-model",
  llmLabel: "Test",
  attempts: 1,
  inputTokens: 10,
  outputTokens: 20,
};

function candidate(files: { html: string; css: string; js: string }) {
  return {
    value: {
      title: "Test Scene",
      subtitle: "Testing",
      summary: "A test",
      packages: [],
      files,
      notes: [],
    },
    usage,
  };
}

function version(id: string, number: number, source: string) {
  return {
    id,
    project_id: "project-1",
    workspace_id: "ws-1",
    version_number: number,
    label: "AI draft",
    source,
    parent_version_id: null,
    title: "Test Scene",
    subtitle: "Testing",
    files: validFiles,
    packages: [],
    data: {},
    width: 1920,
    height: 1080,
    fps: 30,
    duration_seconds: 6,
    frame_count: 180,
    preview_job_id: null,
    preview_storage_path: null,
    preview_status: "done",
    diagnostics: {
      ok: true,
      nonBlank: true,
      meanLuma: 40,
      lumaStdDev: 20,
      pageErrors: [],
      runtimeError: null,
    },
    inspected_at: new Date().toISOString(),
    render_job_id: null,
    clip_storage_path: null,
    clip_status: "none",
    clip_media_probe: null,
    created_by: "user-1",
    created_at: new Date().toISOString(),
  };
}

const failedDiagnostics = {
  ok: false,
  nonBlank: true,
  meanLuma: 40,
  lumaStdDev: 20,
  pageErrors: ["Error: boom"],
  runtimeError: "Error: boom",
  domText: "Test Scene Headline",
  canvasCount: 0,
  elementCount: 2,
};
const passedDiagnostics = {
  ok: true,
  nonBlank: true,
  meanLuma: 40,
  lumaStdDev: 20,
  pageErrors: [],
  runtimeError: null,
  domText: "Test Scene Headline",
  canvasCount: 0,
  elementCount: 2,
};

describe("Browser Studio AI agent repair loop", () => {
  beforeEach(() => {
    completeStructured.mockReset();
    createStudioVersion.mockReset();
    getStudioProject.mockReset();
    inspectStudioVersion.mockReset();
    renderStudioVersionClip.mockReset();
  });

  it("detects a runtime defect in the browser inspection and repairs it with a new version", async () => {
    completeStructured.mockResolvedValueOnce(candidate(brokenFiles)).mockResolvedValueOnce({
      value: { packages: [], files: validFiles, notes: ["Fixed the runtime throw."] },
      usage,
    });
    const first = version("version-1", 1, "ai");
    const repaired = version("version-2", 2, "ai_repair");
    createStudioVersion.mockResolvedValueOnce(first).mockResolvedValueOnce(repaired);
    inspectStudioVersion
      .mockResolvedValueOnce({
        version: first,
        diagnostics: failedDiagnostics,
        storagePath: null,
        jobId: "preview-1",
      })
      .mockResolvedValueOnce({
        version: repaired,
        diagnostics: passedDiagnostics,
        storagePath: "ws/preview-2.png",
        jobId: "preview-2",
      });
    getStudioProject.mockResolvedValue({
      project: {
        id: "project-1",
        name: "Test Scene",
        description: "",
        brief: "",
        kind: "custom",
        template_id: null,
        control_mode: "ai",
        status: "ready",
        current_version_id: "version-2",
        metadata: {},
        created_by: "user-1",
        created_at: "",
        updated_at: "",
      },
      versions: [repaired, first],
      currentVersion: repaired,
    });

    const result = await runBrowserStudioAgent(fakeDb() as never, {
      workspaceId: "ws-1",
      userId: "user-1",
      mode: "generate",
      prompt: "Create a test scene with a headline.",
      kind: undefined,
      durationSeconds: 6,
      maxRepairs: 2,
      renderFinal: false,
    });

    expect(result.projectId).toBe("project-1");
    expect(result.versionId).toBe("version-2");
    expect(result.inspections).toBe(2);
    expect(result.repairs).toBe(1);
    expect(result.report).toContain("Inspections: 2; repairs: 1");
    expect(result.report).toContain("passed");
    expect(createStudioVersion).toHaveBeenCalledTimes(2);
    expect(createStudioVersion.mock.calls[0]?.[1]).toMatchObject({ source: "ai" });
    expect(createStudioVersion.mock.calls[1]?.[1]).toMatchObject({
      source: "ai_repair",
      parentVersionId: "version-1",
    });
    const repairPrompt = String(completeStructured.mock.calls[1]?.[2]?.prompt ?? "");
    expect(repairPrompt).toContain("REPAIR THE EXISTING PROJECT");
    expect(repairPrompt).toContain("Error: boom");
    expect(result.diagnostics.pageErrors).toEqual([]);
  });

  it("rejects unsafe generated files before saving them, then repairs with valid code", async () => {
    completeStructured
      .mockResolvedValueOnce(
        candidate({
          html: '<script src="https://evil.example/x.js"></script><main></main>',
          css: "",
          js: "STUDIO.onFrame(function(){});",
        }),
      )
      .mockResolvedValueOnce({
        value: { packages: [], files: validFiles, notes: ["Removed the external script."] },
        usage,
      });
    const fixed = version("version-1", 1, "ai");
    createStudioVersion.mockResolvedValueOnce(fixed);
    inspectStudioVersion.mockResolvedValueOnce({
      version: fixed,
      diagnostics: passedDiagnostics,
      storagePath: null,
      jobId: "preview-1",
    });
    getStudioProject.mockResolvedValue({
      project: {
        id: "project-1",
        name: "Test Scene",
        description: "",
        brief: "",
        kind: "custom",
        template_id: null,
        control_mode: "ai",
        status: "ready",
        current_version_id: "version-1",
        metadata: {},
        created_by: "user-1",
        created_at: "",
        updated_at: "",
      },
      versions: [fixed],
      currentVersion: fixed,
    });

    const result = await runBrowserStudioAgent(fakeDb() as never, {
      workspaceId: "ws-1",
      userId: "user-1",
      mode: "generate",
      prompt: "Create a safe test scene.",
      durationSeconds: 6,
      maxRepairs: 2,
      renderFinal: false,
    });

    expect(createStudioVersion).toHaveBeenCalledTimes(1);
    expect(result.inspections).toBe(1);
    expect(result.repairs).toBe(1);
    expect(result.report).toContain("Inspections: 1; repairs: 1");
    const repairPrompt = String(completeStructured.mock.calls[1]?.[2]?.prompt ?? "");
    expect(repairPrompt).toContain("Code validation error");
    expect(repairPrompt).toContain("external");
  });

  it("fails closed with a report when repairs are exhausted", async () => {
    completeStructured.mockResolvedValue(candidate(brokenFiles));
    const first = version("version-1", 1, "ai");
    const second = version("version-2", 2, "ai_repair");
    createStudioVersion.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    inspectStudioVersion
      .mockResolvedValueOnce({
        version: first,
        diagnostics: failedDiagnostics,
        storagePath: null,
        jobId: "p1",
      })
      .mockResolvedValueOnce({
        version: second,
        diagnostics: failedDiagnostics,
        storagePath: null,
        jobId: "p2",
      });

    await expect(
      runBrowserStudioAgent(fakeDb() as never, {
        workspaceId: "ws-1",
        userId: "user-1",
        mode: "generate",
        prompt: "Create a test scene.",
        durationSeconds: 6,
        maxRepairs: 1,
        renderFinal: false,
      }),
    ).rejects.toMatchObject({
      name: "BrowserStudioAgentError",
      result: { ok: false, inspections: 2, repairs: 1 },
    });
    expect(createStudioVersion).toHaveBeenCalledTimes(2);
  });
});
