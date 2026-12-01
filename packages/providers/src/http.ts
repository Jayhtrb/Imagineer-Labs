import { messageForStatus, ProviderError, redactSecrets, statusFromHttp } from "./errors";
import type { ProviderRequestContext } from "./types";

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Joins a base URL and a path without duplicating slashes. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/**
 * Performs a JSON GET with timeout and normalised errors. Error messages are
 * redacted so provider responses can't leak the key into logs or the UI.
 */
export async function getJson<T>(
  ctx: ProviderRequestContext,
  url: string,
  headers: Record<string, string>,
): Promise<T> {
  const doFetch = ctx.fetch ?? fetch;
  const timeout = AbortSignal.timeout(ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await doFetch(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      signal,
      redirect: "error",
      cache: "no-store",
    });
  } catch (cause) {
    const isTimeout = cause instanceof Error && cause.name === "TimeoutError";
    throw new ProviderError(
      "unreachable",
      isTimeout ? "The provider did not respond in time." : messageForStatus("unreachable"),
    );
  }

  if (!response.ok) {
    const status = statusFromHttp(response.status);
    let detail = "";
    try {
      detail = redactSecrets(await response.text(), ctx.apiKey);
    } catch {
      // ignore unreadable bodies
    }
    const base = messageForStatus(status);
    throw new ProviderError(
      status,
      detail && status === "error" ? `${base} (HTTP ${response.status})` : base,
      response.status,
    );
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ProviderError("error", "The provider returned a response that is not valid JSON.");
  }
}
