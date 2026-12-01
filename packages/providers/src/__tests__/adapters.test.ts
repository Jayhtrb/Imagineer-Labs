import { describe, expect, it } from "vitest";
import { AnthropicAdapter, ANTHROPIC_VERSION } from "../adapters/anthropic";
import { ElevenLabsAdapter } from "../adapters/elevenlabs";
import { GeminiAdapter } from "../adapters/gemini";
import { HuggingFaceAdapter, HUGGINGFACE_WHOAMI_URL } from "../adapters/huggingface";
import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import { PROVIDER_IDS } from "../catalog";
import { getAdapter, resolveBaseUrl } from "../registry";
import { fakeFetch } from "./helpers";

const KEY = "sk-test-0123456789abcdef";

describe("OpenAI-compatible adapter", () => {
  it("lists, de-duplicates and sorts models with a bearer key", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        data: [{ id: "gpt-b", owned_by: "openai" }, { id: "gpt-a" }, { id: "gpt-a" }, { x: 1 }],
      },
    }));
    const models = await new OpenAICompatibleAdapter("openai").listModels({
      apiKey: KEY,
      baseUrl: "https://api.openai.com/v1/",
      fetch,
    });
    expect(models.map((m) => m.id)).toEqual(["gpt-a", "gpt-b"]);
    expect(requests[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it.each([
    [401, "invalid_key"],
    [403, "invalid_key"],
    [429, "rate_limited"],
    [503, "unreachable"],
    [500, "error"],
  ] as const)("maps HTTP %i to %s without leaking the key", async (status, expected) => {
    const { fetch } = fakeFetch(() => ({ status, body: { error: `bad key ${KEY}` } }));
    const result = await new OpenAICompatibleAdapter("groq").testConnection({
      apiKey: KEY,
      baseUrl: "https://api.groq.com/openai/v1",
      fetch,
    });
    expect(result.status).toBe(expected);
    expect(result.models).toEqual([]);
    expect(result.message).not.toContain(KEY);
  });

  it("reports network failures as unreachable", async () => {
    const { fetch } = fakeFetch(() => undefined);
    const result = await new OpenAICompatibleAdapter("openai_compatible").testConnection({
      apiKey: KEY,
      baseUrl: "https://llm.example.com/v1",
      fetch,
    });
    expect(result.status).toBe("unreachable");
  });

  it("rejects non OpenAI-shaped responses", async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { hello: "world" } }));
    const result = await new OpenAICompatibleAdapter("openai_compatible").testConnection({
      apiKey: KEY,
      baseUrl: "https://llm.example.com/v1",
      fetch,
    });
    expect(result.status).toBe("error");
  });

  it("reports healthy connections with latency", async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { data: [{ id: "m1" }] } }));
    const result = await new OpenAICompatibleAdapter("deepseek").testConnection({
      apiKey: KEY,
      baseUrl: "https://api.deepseek.com/v1",
      fetch,
    });
    expect(result).toMatchObject({ status: "healthy", models: [{ id: "m1" }] });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain("1 model");
  });
});

describe("Anthropic adapter", () => {
  it("sends x-api-key + version headers and follows pagination", async () => {
    const { fetch, requests } = fakeFetch((url) =>
      url.includes("after_id")
        ? { status: 200, body: { data: [{ id: "claude-b" }], has_more: false } }
        : {
            status: 200,
            body: {
              data: [{ id: "claude-a", display_name: "Claude A" }],
              has_more: true,
              last_id: "claude-a",
            },
          },
    );
    const models = await new AnthropicAdapter().listModels({
      apiKey: KEY,
      baseUrl: "https://api.anthropic.com/v1",
      fetch,
    });
    expect(models).toEqual([
      { id: "claude-a", displayName: "Claude A", ownedBy: "anthropic" },
      { id: "claude-b", displayName: undefined, ownedBy: "anthropic" },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers["x-api-key"]).toBe(KEY);
    expect(requests[0]?.headers["anthropic-version"]).toBe(ANTHROPIC_VERSION);
    expect(requests[0]?.headers.authorization).toBeUndefined();
    expect(requests[1]?.url).toContain("after_id=claude-a");
  });
});

describe("Gemini adapter", () => {
  it("sends the key in a header, never in the URL, and strips the models/ prefix", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        models: [{ name: "models/gemini-pro", displayName: "Gemini Pro", inputTokenLimit: 32768 }],
      },
    }));
    const models = await new GeminiAdapter().listModels({
      apiKey: KEY,
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      fetch,
    });
    expect(models).toEqual([
      { id: "gemini-pro", displayName: "Gemini Pro", contextWindow: 32768, ownedBy: "google" },
    ]);
    expect(requests[0]?.headers["x-goog-api-key"]).toBe(KEY);
    expect(requests[0]?.url).not.toContain(KEY);
  });
});

describe("Hugging Face adapter", () => {
  it("verifies the token with whoami before listing router models", async () => {
    const { fetch, requests } = fakeFetch((url) =>
      url === HUGGINGFACE_WHOAMI_URL
        ? { status: 401, body: { error: "Invalid credentials" } }
        : { status: 200, body: { data: [{ id: "public-model" }] } },
    );
    const result = await new HuggingFaceAdapter().testConnection({
      apiKey: "hf_invalidtoken123",
      baseUrl: "https://router.huggingface.co/v1",
      fetch,
    });
    expect(result.status).toBe("invalid_key");
    expect(requests).toHaveLength(1);
  });

  it("lists router models for a valid token", async () => {
    const { fetch } = fakeFetch((url) =>
      url === HUGGINGFACE_WHOAMI_URL
        ? { status: 200, body: { name: "user" } }
        : { status: 200, body: { data: [{ id: "meta-llama/Llama-3.1-8B-Instruct" }] } },
    );
    const result = await new HuggingFaceAdapter().testConnection({
      apiKey: "hf_validtoken123",
      baseUrl: "https://router.huggingface.co/v1",
      fetch,
    });
    expect(result.status).toBe("healthy");
    expect(result.models).toHaveLength(1);
  });
});

describe("ElevenLabs adapter", () => {
  it("authenticates with xi-api-key and lists only TTS models", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: [
        {
          model_id: "eleven_multilingual_v2",
          name: "Multilingual v2",
          can_do_text_to_speech: true,
        },
        { model_id: "eleven_english_sts_v2", name: "STS", can_do_text_to_speech: false },
      ],
    }));
    const result = await new ElevenLabsAdapter().testConnection({
      apiKey: KEY,
      baseUrl: "https://api.elevenlabs.io/v1",
      fetch,
    });
    expect(result.status).toBe("healthy");
    expect(result.models).toEqual([
      { id: "eleven_multilingual_v2", displayName: "Multilingual v2", ownedBy: "elevenlabs" },
    ]);
    expect(requests[0]).toMatchObject({
      url: "https://api.elevenlabs.io/v1/models",
      headers: { "xi-api-key": KEY },
    });
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });
});

describe("registry", () => {
  it("has an adapter for every provider", () => {
    for (const id of PROVIDER_IDS) expect(getAdapter(id).id).toBe(id);
  });

  it("pins known providers to their official base URL", () => {
    expect(resolveBaseUrl("openai", "https://evil.example")).toBe("https://api.openai.com/v1");
    expect(resolveBaseUrl("openai_compatible", "https://llm.example.com/v1/")).toBe(
      "https://llm.example.com/v1",
    );
    expect(() => resolveBaseUrl("openai_compatible")).toThrow();
  });
});
