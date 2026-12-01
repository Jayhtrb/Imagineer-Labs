import { messageForStatus, ProviderError } from "../errors";
import type {
  ConnectionTestResult,
  DiscoveredModel,
  ProviderAdapter,
  ProviderRequestContext,
} from "../types";
import type { ProviderId } from "../catalog";

/** Shared `testConnection` built on `listModels`. */
export abstract class BaseAdapter implements ProviderAdapter {
  abstract readonly id: ProviderId;
  abstract listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]>;

  async testConnection(ctx: ProviderRequestContext): Promise<ConnectionTestResult> {
    const started = performance.now();
    try {
      const models = await this.listModels(ctx);
      return {
        status: "healthy",
        latencyMs: Math.round(performance.now() - started),
        message:
          models.length > 0
            ? `Connected — ${models.length} model${models.length === 1 ? "" : "s"} available.`
            : "Connected — no models were listed for this key.",
        models,
      };
    } catch (error) {
      const latencyMs = Math.round(performance.now() - started);
      if (error instanceof ProviderError) {
        return {
          status: error.status,
          latencyMs,
          message: error.message,
          models: [],
          httpStatus: error.httpStatus,
        };
      }
      return { status: "error", latencyMs, message: messageForStatus("error"), models: [] };
    }
  }
}

export function sortModels(models: DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  return models
    .filter((m) => m.id && !seen.has(m.id) && seen.add(m.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}
