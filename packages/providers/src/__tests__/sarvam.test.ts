import { describe, expect, it, vi } from "vitest";
import { PROVIDERS, providersWithCapability } from "../catalog";
import { getAdapter, resolveBaseUrl } from "../registry";

const KEY = "sarvam_TEST_key_0123456789abcdef";
const ctx = (status: number, body: unknown) => {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  return {
    fetch,
    ctx: {
      apiKey: KEY,
      baseUrl: resolveBaseUrl("sarvam"),
      fetch: fetch as typeof globalThis.fetch,
    },
  };
};

describe("Sarvam API Hub adapter", () => {
  it("is a voice provider on Sarvam's official endpoint", () => {
    expect(PROVIDERS.sarvam).toMatchObject({ capabilities: ["voice"], requiresBaseUrl: false });
    expect(resolveBaseUrl("sarvam", "https://evil.example")).toBe("https://api.sarvam.ai");
    expect(providersWithCapability("voice").map((p) => p.id)).toContain("sarvam");
  });

  it("treats a validation error on the empty probe as an accepted key (no audio generated)", async () => {
    const { fetch, ctx: c } = ctx(400, {
      error: { message: "text must not be empty", code: "invalid_request_error" },
    });
    const result = await getAdapter("sarvam").testConnection(c);
    expect(result.status).toBe("healthy");
    expect(result.models.map((m) => m.id)).toEqual(["bulbul:v3", "bulbul:v4-flash"]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.sarvam.ai/text-to-speech");
    expect(new Headers(init?.headers).get("api-subscription-key")).toBe(KEY);
    expect(JSON.parse(String(init?.body)).text).toBe("");
  });

  it.each([
    [403, "invalid_api_key_error", "invalid_key"],
    [429, "rate_limit_exceeded_error", "rate_limited"],
    [402, "insufficient_quota_error", "rate_limited"],
    [503, "internal_server_error", "unreachable"],
  ])("reports HTTP %i (%s) as %s without leaking the key", async (status, code, expected) => {
    const { ctx: c } = ctx(status, { error: { message: `bad ${KEY}`, code } });
    const result = await getAdapter("sarvam").testConnection(c);
    expect(result.status).toBe(expected);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});
