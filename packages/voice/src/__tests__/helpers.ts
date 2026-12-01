import { vi } from "vitest";

export interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Route = (
  url: string,
  method: string,
) => { status: number; body?: unknown; bytes?: Uint8Array; contentType?: string } | undefined;

export function fakeFetch(route: Route) {
  const requests: Recorded[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString();
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    requests.push({
      url,
      method,
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const res = route(url, method);
    if (!res) throw new TypeError("fetch failed");
    const payload =
      res.bytes ?? (typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? {}));
    return new Response(payload as BodyInit, {
      status: res.status,
      headers: { "content-type": res.contentType ?? "application/json" },
    });
  });
  return { fetch: fn as unknown as typeof fetch, requests };
}

/** base64 of `n` bytes of 16-bit PCM silence. */
export function pcmBase64(seconds: number, rate = 24_000) {
  return btoa(String.fromCharCode(...new Uint8Array(Math.round(seconds * rate) * 2)));
}
