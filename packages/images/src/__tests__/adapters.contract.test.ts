/**
 * Provider contract tests with a mocked `fetch` — no network, no paid calls.
 * Request shapes follow the providers' API references checked on 2026-12-02.
 */
import { describe, expect, it } from "vitest";
import {
  capabilitiesFor,
  encodePng,
  GeminiImageAdapter,
  normalizeRequest,
  OpenAIImageAdapter,
  validateImageBytes,
  type ImageGenerationInput,
  type ImageProviderId,
} from "../index";

const KEY = "sk-proj-CONTRACTTESTKEY00000000000000";
const GKEY = "AIzaSyCONTRACTTESTKEY0000000000000000";
const png = (w = 32, h = 18) => encodePng(w, h, (x, y) => [x * 7, y * 9, 120]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

type Step = Response | Error | ((init: RequestInit) => Promise<Response>);
function fakeFetch(steps: Step[]) {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  let i = 0;
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      init,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const step = steps[Math.min(i++, steps.length - 1)]!;
    if (step instanceof Error) throw step;
    if (typeof step === "function") return step(init);
    return step.clone();
  }) as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function request(provider: ImageProviderId, input: ImageGenerationInput) {
  return normalizeRequest(provider, input, capabilitiesFor(provider, input.model));
}

const openaiCtx = (fetch: typeof globalThis.fetch, timeoutMs?: number) => ({
  apiKey: KEY,
  baseUrl: "https://api.openai.com/v1",
  fetch,
  timeoutMs,
});
const geminiCtx = (fetch: typeof globalThis.fetch, timeoutMs?: number) => ({
  apiKey: GKEY,
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  fetch,
  timeoutMs,
});

// ─── OpenAI ──────────────────────────────────────────────────────────────────
describe("OpenAI adapter contract", () => {
  const live = new OpenAIImageAdapter({ live: true });

  it("sends a documented Images API request and normalizes the response", async () => {
    const { fn, calls } = fakeFetch([
      json(200, {
        created: 1_764_633_600,
        output_format: "png",
        size: "1536x864",
        quality: "medium",
        data: [{ b64_json: b64(png()) }, { b64_json: b64(png(16, 16)) }],
        usage: {
          input_tokens: 40,
          output_tokens: 2000,
          total_tokens: 2040,
          input_tokens_details: { text_tokens: 40, image_tokens: 0 },
          output_tokens_details: { image_tokens: 2000, text_tokens: 0 },
        },
      }),
    ]);
    const req = request("openai", {
      model: "gpt-image-2",
      prompt: "Calm gradient",
      candidates: 2,
      aspectRatio: "16:9",
      outputFormat: "png",
      providerSettings: { background: "opaque", moderation: "auto" },
    });
    const result = await live.generate(openaiCtx(fn), req);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/images/generations");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.init.redirect).toBe("error");
    expect(calls[0]!.body).toEqual({
      model: "gpt-image-2",
      prompt: "Calm gradient",
      n: 2,
      size: "1536x864",
      quality: "medium",
      output_format: "png",
      background: "opaque",
      moderation: "auto",
    });
    // Never the legacy URL path.
    expect(calls[0]!.body).not.toHaveProperty("response_format");

    expect(result).toMatchObject({
      provider: "openai",
      model: "gpt-image-2",
      requested: 2,
      licence: null,
      usage: { images: 2, inputTokens: 40, outputTokens: 2000, requests: 1 },
      metadata: {
        createdAt: "2025-12-02T00:00:00.000Z",
        extra: { size: "1536x864", quality: "medium" },
      },
    });
    expect(result.usage.details).toMatchObject({
      output_image_tokens: 2000,
      input_text_tokens: 40,
    });
    expect(result.images[0]!.declaredMimeType).toBe("image/png");
    // Bytes are real images; dimensions come from the bytes, not the response.
    expect(await validateImageBytes(result.images[0]!.data)).toMatchObject({
      ok: true,
      info: { width: 32, height: 18 },
    });
  });

  it("maps quality tiers and uses fixed sizes for fixed-size models", async () => {
    const { fn, calls } = fakeFetch([json(200, { data: [{ b64_json: b64(png()) }] })]);
    await live.generate(
      openaiCtx(fn),
      request("openai", {
        model: "chatgpt-image-latest",
        prompt: "x",
        aspectRatio: "9:16",
        quality: "high",
        outputFormat: "webp",
        providerSettings: { outputCompression: 80 },
      }),
    );
    expect(calls[0]!.body).toMatchObject({
      size: "1024x1536",
      quality: "high",
      output_format: "webp",
      output_compression: 80,
    });
  });

  it("rejects invalid combinations before any request", async () => {
    const { fn, calls } = fakeFetch([json(200, {})]);
    await expect(
      live.generate(
        openaiCtx(fn),
        request("openai", {
          model: "gpt-image-2",
          prompt: "x",
          outputFormat: "jpeg",
          providerSettings: { background: "transparent" },
        }),
      ),
    ).rejects.toMatchObject({
      code: "invalid_request",
      message: expect.stringMatching(/transparent/),
    });
    await expect(
      live.generate(
        openaiCtx(fn),
        request("openai", {
          model: "gpt-image-2",
          prompt: "x",
          outputFormat: "png",
          providerSettings: { outputCompression: 50 },
        }),
      ),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const unsupported = normalizeRequest(
      "openai",
      { model: "gpt-image-2", prompt: "x" },
      capabilitiesFor("openai", "gpt-image-2"),
    );
    await expect(
      live.generate(openaiCtx(fn), { ...unsupported, model: "gpt-image-1" }),
    ).rejects.toMatchObject({ code: "unsupported" });
    expect(calls).toHaveLength(0);
  });

  it("refuses to call the provider unless live calls are enabled", async () => {
    const { fn, calls } = fakeFetch([json(200, {})]);
    await expect(
      new OpenAIImageAdapter().generate(
        openaiCtx(fn),
        request("openai", { model: "gpt-image-2", prompt: "x" }),
      ),
    ).rejects.toMatchObject({ code: "not_enabled" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [
      401,
      {
        error: {
          message: `Incorrect API key provided: ${KEY}`,
          type: "invalid_request_error",
          code: "invalid_api_key",
        },
      },
      "invalid_key",
      false,
    ],
    [
      403,
      { error: { message: "Your organization must be verified to use this model." } },
      "invalid_key",
      false,
    ],
    [
      429,
      { error: { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" } },
      "rate_limited",
      true,
    ],
    [
      400,
      {
        error: {
          message: "Your request was rejected by the safety system.",
          type: "image_generation_user_error",
          code: "moderation_blocked",
        },
      },
      "content_policy",
      false,
    ],
    [
      400,
      { error: { message: "Invalid size", type: "invalid_request_error", param: "size" } },
      "invalid_request",
      false,
    ],
    [500, { error: { message: "Internal error" } }, "provider_error", true],
    [503, { error: { message: "Overloaded" } }, "unreachable", true],
  ])("maps HTTP %s to a normalized error (%s)", async (status, body, code, retryable) => {
    const { fn } = fakeFetch([json(status, body)]);
    const error = await live
      .generate(openaiCtx(fn), request("openai", { model: "gpt-image-2", prompt: "x" }))
      .catch((e) => e);
    expect(error).toMatchObject({ code, retryable, httpStatus: status });
    expect(String(error.detail ?? "")).not.toContain(KEY);
    expect(error.message).not.toContain(KEY);
  });

  it("maps timeouts and outages", async () => {
    const hang = fakeFetch([
      (init) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })),
          ),
        ),
    ]);
    await expect(
      live.generate(
        openaiCtx(hang.fn, 20),
        request("openai", { model: "gpt-image-2", prompt: "x" }),
      ),
    ).rejects.toMatchObject({
      code: "timeout",
      retryable: true,
    });
    const down = fakeFetch([new TypeError("fetch failed")]);
    await expect(
      live.generate(openaiCtx(down.fn), request("openai", { model: "gpt-image-2", prompt: "x" })),
    ).rejects.toMatchObject({
      code: "unreachable",
    });
  });

  it("treats malformed or missing image output as errors and never fetches URLs", async () => {
    const run = async (response: Response) => {
      const { fn, calls } = fakeFetch([response]);
      const error = await live
        .generate(openaiCtx(fn), request("openai", { model: "gpt-image-2", prompt: "x" }))
        .catch((e) => e);
      expect(calls).toHaveLength(1); // nothing followed up, e.g. no URL fetch
      return error;
    };
    expect(await run(new Response("<html>gateway</html>", { status: 200 }))).toMatchObject({
      code: "invalid_response",
    });
    expect(await run(json(200, { created: 1 }))).toMatchObject({ code: "invalid_response" });
    expect(await run(json(200, { data: [] }))).toMatchObject({ code: "no_image" });
    expect(
      await run(json(200, { data: [{ url: "https://files.example/attack.png" }] })),
    ).toMatchObject({
      code: "invalid_response",
      message: expect.stringMatching(/never fetched/),
    });
    expect(await run(json(200, { data: [{ b64_json: "not base64!!" }] }))).toMatchObject({
      code: "invalid_response",
    });
    expect(await run(json(200, { data: ["oops"] }))).toMatchObject({ code: "invalid_response" });
  });

  it("caps returned images at the number requested", async () => {
    const { fn } = fakeFetch([
      json(200, {
        data: [{ b64_json: b64(png()) }, { b64_json: b64(png()) }, { b64_json: b64(png()) }],
      }),
    ]);
    const result = await live.generate(
      openaiCtx(fn),
      request("openai", { model: "gpt-image-2", prompt: "x", candidates: 1 }),
    );
    expect(result.images).toHaveLength(1);
  });
});

// ─── Gemini ──────────────────────────────────────────────────────────────────
const geminiImage = (
  bytes = png(),
  mimeType = "image/png",
  extra: Record<string, unknown> = {},
) => ({
  responseId: "resp-1",
  modelVersion: "gemini-3.1-flash-image",
  candidates: [
    {
      finishReason: "STOP",
      content: {
        role: "model",
        parts: [{ text: "Here is your image." }, { inlineData: { mimeType, data: b64(bytes) } }],
      },
    },
  ],
  usageMetadata: {
    promptTokenCount: 12,
    candidatesTokenCount: 1120,
    totalTokenCount: 1132,
    candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }],
  },
  ...extra,
});

describe("Gemini adapter contract", () => {
  const live = new GeminiImageAdapter({ live: true });

  it("sends a documented generateContent request and normalizes the response", async () => {
    const { fn, calls } = fakeFetch([json(200, geminiImage())]);
    const req = request("gemini", {
      model: "models/gemini-3.1-flash-image",
      prompt: "Neon skyline",
      aspectRatio: "9:16",
      providerSettings: { imageSize: "2K" },
    });
    const result = await live.generate(geminiCtx(fn), req);

    expect(calls[0]!.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent",
    );
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe(GKEY);
    expect(calls[0]!.url).not.toContain(GKEY); // key never in the URL
    expect(calls[0]!.body).toEqual({
      contents: [{ role: "user", parts: [{ text: "Neon skyline" }] }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio: "9:16", imageSize: "2K" },
      },
    });
    expect(result).toMatchObject({
      provider: "gemini",
      model: "gemini-3.1-flash-image",
      requested: 1,
      licence: null,
      usage: { images: 1, inputTokens: 12, outputTokens: 1120, requests: 1 },
      metadata: {
        requestId: "resp-1",
        extra: { modelVersion: "gemini-3.1-flash-image", providerDocumentedWatermark: "SynthID" },
      },
    });
    expect(result.usage.details).toMatchObject({ output_image_tokens: 1120, total_tokens: 1132 });
    expect(result.images[0]!.declaredMimeType).toBe("image/png");
    expect(await validateImageBytes(result.images[0]!.data)).toMatchObject({
      ok: true,
      info: { width: 32, height: 18 },
    });
  });

  it("omits imageSize for models without size tiers", async () => {
    const { fn, calls } = fakeFetch([json(200, geminiImage())]);
    await live.generate(
      geminiCtx(fn),
      request("gemini", { model: "gemini-2.5-flash-image", prompt: "x", aspectRatio: "1:1" }),
    );
    expect(calls[0]!.body).toMatchObject({
      generationConfig: { imageConfig: { aspectRatio: "1:1" } },
    });
    expect(
      (calls[0]!.body as { generationConfig: { imageConfig: object } }).generationConfig
        .imageConfig,
    ).not.toHaveProperty("imageSize");
  });

  it("makes one request per candidate and sums usage", async () => {
    const { fn, calls } = fakeFetch([
      json(200, geminiImage()),
      json(200, geminiImage()),
      json(200, geminiImage()),
    ]);
    const result = await live.generate(
      geminiCtx(fn),
      request("gemini", { model: "gemini-3-pro-image", prompt: "x", candidates: 3 }),
    );
    expect(calls).toHaveLength(3);
    expect(result.images).toHaveLength(3);
    expect(result.usage).toMatchObject({ images: 3, requests: 3, outputTokens: 3360 });
  });

  it("keeps already generated images when a later request fails, and reports it", async () => {
    const { fn } = fakeFetch([
      json(200, geminiImage()),
      json(429, { error: { code: 429, message: "Quota", status: "RESOURCE_EXHAUSTED" } }),
    ]);
    const result = await live.generate(
      geminiCtx(fn),
      request("gemini", { model: "gemini-3-pro-image", prompt: "x", candidates: 3 }),
    );
    expect(result.images).toHaveLength(1);
    expect(result.metadata.extra).toMatchObject({ stoppedEarly: "rate_limited" });
    expect(result.usage.requests).toBe(2);
  });

  it("reports a text-only reply as no image", async () => {
    const { fn } = fakeFetch([
      json(200, {
        candidates: [
          { finishReason: "STOP", content: { parts: [{ text: "I can describe it instead…" }] } },
        ],
      }),
    ]);
    await expect(
      live.generate(
        geminiCtx(fn),
        request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }),
      ),
    ).rejects.toMatchObject({
      code: "no_image",
      message: expect.stringMatching(/text instead of an image/),
    });
  });

  it.each([
    [
      { promptFeedback: { blockReason: "SAFETY" } },
      "content_policy",
      /blocked this prompt \(SAFETY\)/,
    ],
    [
      { promptFeedback: { blockReason: "PROHIBITED_CONTENT" }, candidates: [] },
      "content_policy",
      /PROHIBITED_CONTENT/,
    ],
    [
      { candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }] },
      "content_policy",
      /IMAGE_SAFETY/,
    ],
    [
      { candidates: [{ finishReason: "IMAGE_PROHIBITED_CONTENT" }] },
      "content_policy",
      /IMAGE_PROHIBITED_CONTENT/,
    ],
    [
      { candidates: [{ finishReason: "NO_IMAGE", content: { parts: [] } }] },
      "no_image",
      /NO_IMAGE/,
    ],
  ])("maps safety and blocking signals (%#)", async (body, code, message) => {
    const { fn } = fakeFetch([json(200, body)]);
    await expect(
      live.generate(
        geminiCtx(fn),
        request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }),
      ),
    ).rejects.toMatchObject({
      code,
      message: expect.stringMatching(message),
    });
  });

  it("treats malformed or missing output as errors", async () => {
    const run = (body: unknown) => {
      const { fn } = fakeFetch([body instanceof Response ? body : json(200, body)]);
      return live
        .generate(
          geminiCtx(fn),
          request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }),
        )
        .catch((e) => e);
    };
    expect(await run({})).toMatchObject({ code: "invalid_response" });
    expect(await run({ candidates: ["x"] })).toMatchObject({ code: "invalid_response" });
    expect(
      await run({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: "%%%" } }] } },
        ],
      }),
    ).toMatchObject({
      code: "invalid_response",
    });
    // Non-image inline data is ignored, leaving no image.
    expect(
      await run({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "audio/wav", data: b64(png()) } }] } },
        ],
      }),
    ).toMatchObject({
      code: "no_image",
    });
    expect(await run(new Response("not json", { status: 200 }))).toMatchObject({
      code: "invalid_response",
    });
  });

  it.each([
    [401, "UNAUTHENTICATED", "invalid_key"],
    [403, "PERMISSION_DENIED", "invalid_key"],
    [402, "payment_required", "rate_limited"],
    [429, "RESOURCE_EXHAUSTED", "rate_limited"],
    [400, "INVALID_ARGUMENT", "invalid_request"],
    [404, "model_not_found", "invalid_request"],
    [500, "INTERNAL", "provider_error"],
    [503, "UNAVAILABLE", "unreachable"],
    [504, "DEADLINE_EXCEEDED", "timeout"],
  ])("maps HTTP %s (%s) to %s", async (status, statusText, code) => {
    const { fn } = fakeFetch([
      json(status, {
        error: { code: status, message: `Problem with key ${GKEY}`, status: statusText },
      }),
    ]);
    const error = await live
      .generate(geminiCtx(fn), request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }))
      .catch((e) => e);
    expect(error).toMatchObject({ code });
    expect(String(error.detail ?? "")).not.toContain(GKEY);
  });

  it("maps timeouts and outages, and refuses unsupported models without calling", async () => {
    const hang = fakeFetch([
      (init) =>
        new Promise<Response>((_, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })),
          ),
        ),
    ]);
    await expect(
      live.generate(
        geminiCtx(hang.fn, 20),
        request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }),
      ),
    ).rejects.toMatchObject({
      code: "timeout",
    });
    const down = fakeFetch([new TypeError("fetch failed")]);
    await expect(
      live.generate(
        geminiCtx(down.fn),
        request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" }),
      ),
    ).rejects.toMatchObject({
      code: "unreachable",
    });
    const none = fakeFetch([json(200, geminiImage())]);
    const req = request("gemini", { model: "gemini-3.1-flash-image", prompt: "x" });
    await expect(
      live.generate(geminiCtx(none.fn), { ...req, model: "imagen-4.0-generate-001" }),
    ).rejects.toMatchObject({ code: "unsupported" });
    expect(none.calls).toHaveLength(0);
  });
});
