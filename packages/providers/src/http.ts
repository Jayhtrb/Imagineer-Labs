import { messageForStatus, ProviderError, redactSecrets, statusFromHttp } from "./errors";
import type { ProviderRequestContext } from "./types";

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Joins a base URL and a path without duplicating slashes. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** JSON-serialised when not a string. */
  body?: unknown;
}

/**
 * Fetch with timeout, no redirects and normalised, redacted errors. Provider
 * error bodies are redacted so they can't leak the key into logs or the UI.
 */
export async function request(
  ctx: ProviderRequestContext,
  url: string,
  options: RequestOptions = {},
): Promise<Response> {
  const doFetch = ctx.fetch ?? fetch;
  const timeout = AbortSignal.timeout(ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const hasBody = options.body !== undefined;

  let response: Response;
  try {
    response = await doFetch(url, {
      method: options.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(hasBody ? { "content-type": "application/json" } : {}),
        ...options.headers,
      },
      body: hasBody
        ? typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body)
        : undefined,
      signal,
      redirect: "error",
      // Opt out of Next.js fetch caching; not part of Node's RequestInit type.
      ...({ cache: "no-store" } as object),
    });
  } catch (cause) {
    if (ctx.signal?.aborted) throw new ProviderError("error", "The request was canceled.");
    const isTimeout = cause instanceof Error && cause.name === "TimeoutError";
    throw new ProviderError(
      "unreachable",
      isTimeout ? "The provider did not respond in time." : messageForStatus("unreachable"),
      undefined,
      undefined,
      isTimeout,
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
      detail || undefined,
    );
  }
  return response;
}

/** JSON request (GET by default). */
export async function requestJson<T>(
  ctx: ProviderRequestContext,
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const response = await request(ctx, url, options);
  try {
    return (await response.json()) as T;
  } catch {
    throw new ProviderError("error", "The provider returned a response that is not valid JSON.");
  }
}

/** Binary response body (e.g. generated audio). */
export async function requestBytes(
  ctx: ProviderRequestContext,
  url: string,
  options: RequestOptions = {},
): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const response = await request(ctx, url, options);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
  };
}

/** JSON GET — kept for the existing adapters. */
export function getJson<T>(
  ctx: ProviderRequestContext,
  url: string,
  headers: Record<string, string>,
): Promise<T> {
  return requestJson<T>(ctx, url, { headers });
}
