import {
  CapabilityError,
  type CapabilityContext,
  type CapabilityRegistry,
  type CapabilityResult,
} from "./capabilities";

/**
 * Standard execution adapter for approved capabilities.
 *
 * It is the single place where a production run's capability invocation is
 * approved, permission-checked, bounded by a timeout and audited. Built-in
 * capabilities keep fetching their provider credentials through the API Hub
 * (the adapter never passes worker env/secrets into them). Future external MCP
 * integrations go through `invokeIntegration`, which additionally requires an
 * approved+activated evaluation, resolves `\${ENV:NAME}` placeholders only at
 * the executor boundary and redacts resolved values from errors/audit.
 */

export interface IntegrationInvocation {
  entryId: string;
  kind: "mcp_stdio" | "mcp_http";
  workspaceId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface IntegrationApprovalRecord {
  approved: boolean;
  activated: boolean;
  reason?: string;
}

export interface IntegrationExecutionRequest extends IntegrationInvocation {
  /** Config with `${ENV:NAME}` placeholders resolved. Never logged or audited. */
  config: Record<string, unknown>;
}

export type IntegrationExecutor = (
  request: IntegrationExecutionRequest,
  options: { signal: AbortSignal },
) => Promise<unknown>;

export interface CapabilityInvocationAuditEvent {
  kind: "capability" | "integration";
  id: string;
  runId: string | null;
  stageKey: string | null;
  outcome: "succeeded" | "failed" | "denied" | "timeout";
  durationMs: number;
  reason?: string;
}

export interface CapabilityInvocationAdapterOptions {
  /** Default timeout for a capability invocation. */
  defaultTimeoutMs?: number;
  /** Per-capability timeout overrides. */
  capabilityTimeoutsMs?: Record<string, number>;
  /** Timeout for future external integration execution. */
  integrationTimeoutMs?: number;
  /**
   * Explicit capability allowlist. When omitted the adapter derives approval
   * from `context.run.plan.capabilities` (the capabilities approved for the
   * run). If neither is present the invocation is denied.
   */
  approvedCapabilityIds?: readonly string[];
  /** Optional custom approval hook (wins over the allowlist). */
  approveCapability?: (capabilityId: string, context: CapabilityContext) => boolean;
  /** External integration approval/permission check (evaluation + activation + workspace). */
  approveIntegration?: (
    invocation: IntegrationInvocation,
  ) => IntegrationApprovalRecord | Promise<IntegrationApprovalRecord>;
  /** Resolves `${ENV:NAME}` placeholders for future MCP integrations. */
  resolveEnv?: (name: string) => string | undefined;
  /** Executor for future MCP integrations (e.g. the render-worker connectors bridge). */
  integrationExecutor?: IntegrationExecutor;
  now?: () => number;
  audit?: (event: CapabilityInvocationAuditEvent) => void | Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_INTEGRATION_TIMEOUT_MS = 120_000;
const ENV_PLACEHOLDER = /\$\{ENV:([A-Z][A-Z0-9_]*)\}/g;

function resolvedStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === "string") {
    if (!found.includes(value)) found.push(value);
    return found;
  }
  if (Array.isArray(value)) {
    for (const item of value) resolvedStrings(item, found);
    return found;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      resolvedStrings(item, found);
    }
  }
  return found;
}

function resolveConfig(
  config: Record<string, unknown>,
  resolveEnv: (name: string) => string | undefined,
  secrets: Set<string>,
  missing: Set<string>,
): Record<string, unknown> {
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(ENV_PLACEHOLDER, (match, name: string) => {
        const resolved = resolveEnv(name);
        if (resolved === undefined) {
          missing.add(name);
          return match;
        }
        secrets.add(resolved);
        return resolved;
      });
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        out[key] = walk(item);
      }
      return out;
    }
    return value;
  };
  return walk(config) as Record<string, unknown>;
}

function redact(message: string, secrets: Iterable<string>): string {
  let out = message;
  for (const secret of secrets) {
    if (secret.length >= 3) out = out.split(secret).join("[redacted]");
  }
  return out.slice(0, 2000);
}

export class CapabilityInvocationAdapter {
  private readonly now: () => number;

  constructor(
    private readonly registry: CapabilityRegistry,
    private readonly options: CapabilityInvocationAdapterOptions = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  private async emit(event: CapabilityInvocationAuditEvent): Promise<void> {
    try {
      await this.options.audit?.(event);
    } catch {
      // Auditing must never break execution.
    }
  }

  private approved(capabilityId: string, context: CapabilityContext): boolean {
    if (context.workspaceId !== context.run.workspaceId) return false;
    if (this.options.approveCapability) {
      return this.options.approveCapability(capabilityId, context);
    }
    if (this.options.approvedCapabilityIds) {
      return this.options.approvedCapabilityIds.includes(capabilityId);
    }
    return (context.run.plan?.capabilities ?? []).includes(capabilityId);
  }

  /** Executes an approved capability with a hard timeout and an audit record. */
  async invoke(capabilityId: string, context: CapabilityContext): Promise<CapabilityResult> {
    const started = this.now();
    const base = {
      kind: "capability" as const,
      id: capabilityId,
      runId: context.run.id,
      stageKey: context.stage.key,
    };
    if (!this.approved(capabilityId, context)) {
      const reason = "Capability is not approved for this run/workspace.";
      await this.emit({ ...base, outcome: "denied", durationMs: 0, reason });
      throw new CapabilityError(
        `Capability "${capabilityId}" is not approved for this production run.`,
        false,
        "capability_not_approved",
      );
    }

    const timeoutMs =
      this.options.capabilityTimeoutsMs?.[capabilityId] ??
      this.options.defaultTimeoutMs ??
      DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(
          new CapabilityError(
            `Capability "${capabilityId}" timed out after ${timeoutMs}ms.`,
            true,
            "capability_timeout",
          ),
        );
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([
        this.registry.invoke(capabilityId, { ...context, signal: controller.signal }),
        timeout,
      ]);
      await this.emit({ ...base, outcome: "succeeded", durationMs: this.now() - started });
      return result;
    } catch (error) {
      const seconds = this.now() - started;
      const message = error instanceof Error ? error.message : "Capability execution failed.";
      await this.emit({
        ...base,
        outcome: timedOut ? "timeout" : "failed",
        durationMs: seconds,
        reason: message.slice(0, 300),
      });
      if (error instanceof CapabilityError) throw error;
      throw new CapabilityError(message, true, "capability_failed");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Future external integration (MCP) entry point. Requires an approved and
   * activated evaluation plus workspace permission from `approveIntegration`;
   * resolves env placeholders only for the executor and never exposes them in
   * audit/error output. No integration is executed unless an executor is wired.
   */
  async invokeIntegration(invocation: IntegrationInvocation): Promise<unknown> {
    const started = this.now();
    const base = {
      kind: "integration" as const,
      id: invocation.entryId,
      runId: null,
      stageKey: null,
    };
    const approval = this.options.approveIntegration
      ? await this.options.approveIntegration(invocation)
      : {
          approved: false,
          activated: false,
          reason: "No integration approval source is configured.",
        };
    if (!approval.approved || !approval.activated) {
      const reason =
        approval.reason ??
        (!approval.approved
          ? "Integration evaluation is not approved."
          : "Integration is approved but not activated for execution.");
      await this.emit({ ...base, outcome: "denied", durationMs: 0, reason });
      throw new CapabilityError(
        `Integration "${invocation.entryId}" cannot execute: ${reason}`,
        false,
        "integration_not_approved",
      );
    }
    const executor = this.options.integrationExecutor;
    if (!executor) {
      await this.emit({
        ...base,
        outcome: "denied",
        durationMs: 0,
        reason: "No integration executor is wired.",
      });
      throw new CapabilityError(
        `Integration "${invocation.entryId}" is approved, but no integration executor is wired in this runtime.`,
        false,
        "integration_executor_unavailable",
      );
    }
    const missing = new Set<string>();
    const secrets = new Set<string>();
    const config = resolveConfig(
      (invocation as IntegrationInvocation & { config?: Record<string, unknown> }).config ?? {},
      (name) => this.options.resolveEnv?.(name),
      secrets,
      missing,
    );
    if (missing.size > 0) {
      const reason = `Missing worker environment variable(s): ${[...missing].join(", ")}.`;
      await this.emit({ ...base, outcome: "failed", durationMs: this.now() - started, reason });
      throw new CapabilityError(reason, false, "integration_credential_missing");
    }
    const timeoutMs = this.options.integrationTimeoutMs ?? DEFAULT_INTEGRATION_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new CapabilityError(
            `Integration "${invocation.entryId}" timed out after ${timeoutMs}ms.`,
            true,
            "integration_timeout",
          ),
        );
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([
        executor(
          {
            entryId: invocation.entryId,
            kind: invocation.kind,
            workspaceId: invocation.workspaceId,
            toolName: invocation.toolName,
            arguments: invocation.arguments,
            config,
          },
          { signal: controller.signal },
        ),
        timeout,
      ]);
      await this.emit({ ...base, outcome: "succeeded", durationMs: this.now() - started });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Integration execution failed.";
      const safe = redact(message, [...secrets, ...resolvedStrings(config)]);
      await this.emit({
        ...base,
        outcome: "failed",
        durationMs: this.now() - started,
        reason: safe.slice(0, 300),
      });
      if (error instanceof CapabilityError) {
        throw new CapabilityError(safe, error.retryable, error.code);
      }
      throw new CapabilityError(safe, true, "integration_failed");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
