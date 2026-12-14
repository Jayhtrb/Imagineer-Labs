import { CapabilityRegistry, type Capability, type CapabilityResult } from "../capabilities";
import type {
  ProductionEventRecord,
  ProductionRunRecord,
  ProductionStageRecord,
  StageStatus,
  StageType,
} from "../schema";
import { productionBriefSchema, type ProductionBrief } from "../schema";
import type { ProductionStore } from "../engine";

export function makeRun(overrides: Partial<ProductionRunRecord> = {}): ProductionRunRecord {
  const brief: ProductionBrief = productionBriefSchema.parse({
    topic: "How artificial intelligence works",
    includeImages: true,
    includeNarration: true,
    includeResearch: false,
    includeSceneProduction: false,
    autopilot: true,
    durationSeconds: 60,
  });
  return {
    id: "run-1",
    workspaceId: "ws-1",
    projectId: "proj-1",
    blueprintId: null,
    budget: {
      allowUnknownCosts: false,
      maxCostUsd: null,
      maxTokens: null,
      maxImages: null,
      maxNarrationCharacters: null,
    },
    replannedFromRunId: null,
    budgetCarryover: [],
    channelProfileId: null,
    channelProfileVersion: null,
    title: "How AI works",
    topic: brief.topic,
    brief,
    status: "planning",
    progress: 0,
    currentStage: null,
    plan: null,
    storyboard: null,
    deliverables: [],
    error: null,
    cancelRequestedAt: null,
    lockedBy: null,
    lockedAt: null,
    createdBy: null,
    startedAt: null,
    finishedAt: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

let stageCounter = 0;

export function makeStage(
  runId: string,
  key: string,
  type: StageType,
  capability: string | null,
  overrides: Partial<ProductionStageRecord> = {},
): ProductionStageRecord {
  stageCounter += 1;
  return {
    id: `stage-${stageCounter}`,
    runId,
    key,
    type,
    title: overrides.title ?? key,
    capability,
    dependsOn: [],
    required: true,
    condition: null,
    maxAttempts: 2,
    status: "pending",
    attempt: 0,
    input: {},
    output: null,
    error: null,
    errorRetryable: null,
    provider: null,
    model: null,
    usage: [],
    costUsd: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

export class MemoryProductionStore implements ProductionStore {
  readonly runs = new Map<string, ProductionRunRecord>();
  readonly stages = new Map<string, ProductionStageRecord[]>();
  readonly events: ProductionEventRecord[] = [];

  addRun(run: ProductionRunRecord): void {
    this.runs.set(run.id, structuredClone(run));
    if (!this.stages.has(run.id)) this.stages.set(run.id, []);
  }

  addStage(stage: ProductionStageRecord): void {
    const list = this.stages.get(stage.runId) ?? [];
    list.push(structuredClone(stage));
    this.stages.set(stage.runId, list);
  }

  async getRun(runId: string): Promise<ProductionRunRecord | null> {
    const run = this.runs.get(runId);
    return run ? structuredClone(run) : null;
  }

  async updateRun(runId: string, patch: Partial<ProductionRunRecord>): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Run ${runId} not found`);
    this.runs.set(runId, { ...run, ...patch });
  }

  async listStages(runId: string): Promise<ProductionStageRecord[]> {
    return (this.stages.get(runId) ?? []).map((stage) => structuredClone(stage));
  }

  async updateStage(stageId: string, patch: Partial<ProductionStageRecord>): Promise<void> {
    for (const [runId, list] of this.stages) {
      const index = list.findIndex((stage) => stage.id === stageId);
      if (index >= 0) {
        list[index] = { ...list[index]!, ...patch };
        this.stages.set(runId, list);
        return;
      }
    }
    throw new Error(`Stage ${stageId} not found`);
  }

  async appendEvent(event: ProductionEventRecord): Promise<void> {
    this.events.push({ ...event });
  }

  async tryLockRun(
    runId: string,
    ownerId: string,
    nowIso: string,
    staleBeforeIso: string,
  ): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run) return false;
    if (run.lockedAt && run.lockedAt >= staleBeforeIso) return false;
    this.runs.set(runId, { ...run, lockedBy: ownerId, lockedAt: nowIso });
    return true;
  }

  async unlockRun(runId: string, ownerId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    if (run.lockedBy === ownerId) {
      this.runs.set(runId, { ...run, lockedBy: null, lockedAt: null });
    }
  }

  stage(runId: string, key: string): ProductionStageRecord {
    const stage = (this.stages.get(runId) ?? []).find((s) => s.key === key);
    if (!stage) throw new Error(`Stage ${key} not found`);
    return stage;
  }

  statuses(runId: string): Record<string, StageStatus> {
    return Object.fromEntries((this.stages.get(runId) ?? []).map((s) => [s.key, s.status]));
  }
}

export interface FakeCapabilityOptions {
  available?: boolean | (() => boolean);
  providers?: string[];
  execute?: (context: Parameters<Capability["execute"]>[0]) => Promise<CapabilityResult>;
  budget?: Capability["budget"];
}

export function fakeCapability(
  id: string,
  kind: Capability["descriptor"]["kind"],
  options: FakeCapabilityOptions = {},
): Capability {
  return {
    descriptor: {
      id,
      name: id,
      description: `Fake ${id}`,
      kind,
      providers: options.providers ?? ["fixture"],
    },
    async availability() {
      const available =
        typeof options.available === "function" ? options.available() : (options.available ?? true);
      return {
        available,
        reason: available ? undefined : `${id} is unavailable in this test`,
        providers: options.providers ?? ["fixture"],
      };
    },
    async execute(context) {
      if (options.execute) return options.execute(context);
      return { status: "succeeded", output: { ok: true, capability: id } };
    },
    ...(options.budget ? { budget: options.budget } : {}),
  };
}

export function makeRegistry(capabilities: Capability[]): CapabilityRegistry {
  const registry = new CapabilityRegistry();
  for (const capability of capabilities) registry.register(capability);
  return registry;
}

export function succeededOutput(id: string): CapabilityResult {
  return {
    status: "succeeded",
    output: { ok: true, capability: id },
    provider: "fixture",
    model: "fixture-1",
  };
}
