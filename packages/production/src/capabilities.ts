import type {
  CapabilityKind,
  ProductionRunRecord,
  ProductionStageRecord,
  UsageRecord,
} from "./schema";

/**
 * A capability is a standard, discoverable way for the AI Director to invoke
 * an existing engine (image generation, voice, rendering, asset search, ...).
 * Implementations live in the web app and wrap existing services — nothing is
 * duplicated here.
 */

export interface CapabilityDescriptor {
  /** Stable id used in plans, e.g. "image.generate". */
  id: string;
  name: string;
  description: string;
  kind: CapabilityKind;
  /** Provider ids that can fulfil this capability (empty for local engines). */
  providers: string[];
}

export interface CapabilityAvailability {
  available: boolean;
  /** Why it is unavailable (or a caveat when available). */
  reason?: string;
  providers: string[];
}

export type CapabilityResult =
  | {
      status: "succeeded";
      output: Record<string, unknown>;
      usage?: UsageRecord[];
      provider?: string;
      model?: string;
    }
  | {
      status: "pending";
      /** Partial output persisted so the next attempt can resume idempotently. */
      output: Record<string, unknown>;
      usage?: UsageRecord[];
      provider?: string;
      model?: string;
      message?: string;
    };

export interface CapabilityLog {
  (
    message: string,
    data?: Record<string, unknown>,
    level?: "info" | "warn" | "error",
  ): Promise<void>;
}

export interface CapabilityContext {
  run: ProductionRunRecord;
  stage: ProductionStageRecord;
  workspaceId: string;
  projectId: string;
  input: Record<string, unknown>;
  /** Output persisted by the previous attempt (or poll); null on first run. */
  previousOutput: Record<string, unknown> | null;
  /** Outputs of every stage in the run, keyed by stage key (succeeded or latest). */
  stageOutputs: Record<string, Record<string, unknown> | null>;
  log: CapabilityLog;
  signal?: AbortSignal;
}

export interface CapabilityAvailabilityContext {
  workspaceId: string;
  /** Present when checking availability for an existing run (engine); optional for planning. */
  run?: ProductionRunRecord | null;
}

export interface CapabilityBudgetContext {
  run: ProductionRunRecord;
  stage: ProductionStageRecord;
  workspaceId: string;
  input: Record<string, unknown>;
  previousOutput: Record<string, unknown> | null;
  stageOutputs: Record<string, Record<string, unknown> | null>;
}

/**
 * Per-invocation budget estimate. `costUsd: null` means the cost cannot be
 * verified from configured prices — a run with a cost cap must not call the
 * provider unless it explicitly allows unknown costs.
 */
export interface CapabilityBudgetEstimate {
  costUsd: number | null;
  tokens?: number;
  images?: number;
  characters?: number;
}

export interface CapabilityBudgetPolicy {
  estimate(
    context: CapabilityBudgetContext,
  ): Promise<CapabilityBudgetEstimate> | CapabilityBudgetEstimate;
}

export interface Capability {
  readonly descriptor: CapabilityDescriptor;
  availability(context: CapabilityAvailabilityContext): Promise<CapabilityAvailability>;
  execute(context: CapabilityContext): Promise<CapabilityResult>;
  /** Optional budget estimate used by the orchestrator before each invocation. */
  budget?: CapabilityBudgetPolicy;
}

export class CapabilityError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
    readonly code = "capability_failed",
  ) {
    super(message);
    this.name = "CapabilityError";
  }
}

export class CapabilityUnavailableError extends CapabilityError {
  constructor(
    message: string,
    readonly capabilityId: string,
  ) {
    super(message, false, "unavailable");
    this.name = "CapabilityUnavailableError";
  }
}

export class CapabilityNotFoundError extends CapabilityError {
  constructor(readonly capabilityId: string) {
    super(`Capability "${capabilityId}" is not registered.`, false, "not_found");
    this.name = "CapabilityNotFoundError";
  }
}

const ID_PATTERN = /^[a-z][a-z0-9_.]{1,63}$/;

export class CapabilityRegistry {
  private readonly capabilities = new Map<string, Capability>();

  /** Registers one capability. Duplicate ids are rejected (no silent override). */
  register(capability: Capability): void {
    const id = capability.descriptor.id;
    if (!ID_PATTERN.test(id)) {
      throw new Error(`Invalid capability id "${id}".`);
    }
    if (this.capabilities.has(id)) {
      throw new Error(`Capability "${id}" is already registered.`);
    }
    this.capabilities.set(id, capability);
  }

  has(id: string): boolean {
    return this.capabilities.has(id);
  }

  get(id: string): Capability | undefined {
    return this.capabilities.get(id);
  }

  /** Every registered descriptor in registration order (the Director sees this). */
  list(): CapabilityDescriptor[] {
    return [...this.capabilities.values()].map((c) => c.descriptor);
  }

  async availability(
    id: string,
    context: CapabilityAvailabilityContext,
  ): Promise<CapabilityAvailability> {
    const capability = this.capabilities.get(id);
    if (!capability) {
      return { available: false, reason: `Capability "${id}" is not registered.`, providers: [] };
    }
    try {
      const result = await capability.availability(context);
      return {
        available: Boolean(result.available),
        reason: result.reason,
        providers: result.providers ?? capability.descriptor.providers,
      };
    } catch (error) {
      return {
        available: false,
        reason: error instanceof Error ? error.message : "Availability check failed.",
        providers: capability.descriptor.providers,
      };
    }
  }

  /** Descriptors plus live availability — what the AI Director plans against. */
  async discover(
    context: CapabilityAvailabilityContext,
  ): Promise<Array<CapabilityDescriptor & { availability: CapabilityAvailability }>> {
    const results: Array<CapabilityDescriptor & { availability: CapabilityAvailability }> = [];
    for (const [id, capability] of this.capabilities) {
      const availability = await this.availability(id, context);
      results.push({ ...capability.descriptor, availability });
    }
    return results;
  }

  async invoke(id: string, context: CapabilityContext): Promise<CapabilityResult> {
    const capability = this.capabilities.get(id);
    if (!capability) throw new CapabilityNotFoundError(id);
    const availability = await capability.availability({
      workspaceId: context.workspaceId,
      run: context.run,
    });
    if (!availability.available) {
      throw new CapabilityUnavailableError(
        availability.reason ?? `Capability "${id}" is unavailable.`,
        id,
      );
    }
    try {
      return await capability.execute(context);
    } catch (error) {
      if (error instanceof CapabilityError) throw error;
      throw new CapabilityError(
        error instanceof Error ? error.message : "Capability execution failed.",
        true,
        "execution_failed",
      );
    }
  }
}

/** Picks the requested provider when asked for, else the first available one. */
export function selectProvider(
  providers: readonly string[],
  preferred?: string | null,
): string | null {
  if (preferred && providers.includes(preferred)) return preferred;
  return providers[0] ?? null;
}
