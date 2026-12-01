import { vi } from "vitest";

export interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
}

type Route = (url: string) => { status: number; body: unknown } | undefined;

/** A fake `fetch` that records requests and answers from `route`. */
export function fakeFetch(route: Route) {
  const requests: RecordedRequest[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    requests.push({ url, headers });
    const res = route(url);
    if (!res) throw new TypeError("fetch failed");
    const body = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(body, {
      status: res.status,
      headers: { "content-type": "application/json" },
    });
  });
  return { fetch: fn as unknown as typeof fetch, requests };
}
