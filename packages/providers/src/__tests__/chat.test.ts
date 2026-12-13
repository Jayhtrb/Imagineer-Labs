import { describe, expect, it } from "vitest";
import { AnthropicAdapter, ANTHROPIC_VERSION } from "../adapters/anthropic";
import { GeminiAdapter } from "../adapters/gemini";
import { HuggingFaceAdapter } from "../adapters/huggingface";
import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import { ProviderError } from "../errors";
import { getAdapter } from "../registry";
import type { ChatMessage } from "../types";
import { fakeFetch } from "./helpers";

const KEY = "sk-test-0123456789abcdef";
const request = {
  model: "m1",
  system: "You are a director.",
  messages: [{ role: "user" as const, content: "Pitch it." }],
  temperature: 0.7,
  maxTokens: 800,
  json: true,
};

function bodies(requests: { url: string }[], fetchMock: { mock: { calls: unknown[][] } }) {
  return fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)));
}

describe("chat", () => {
  it("OpenAI: system message, json mode and max_completion_tokens", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        model: "gpt-x-2026",
        choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      },
    }));
    const result = await new OpenAICompatibleAdapter("openai").chat(
      { apiKey: KEY, baseUrl: "https://api.openai.com/v1", fetch },
      request,
    );
    expect(result).toEqual({
      text: '{"ok":true}',
      model: "gpt-x-2026",
      inputTokens: 12,
      outputTokens: 5,
      finishReason: "stop",
    });
    expect(requests[0]).toMatchObject({
      url: "https://api.openai.com/v1/chat/completions",
      headers: { authorization: `Bearer ${KEY}` },
    });
    expect(bodies(requests, fetch as never)[0]).toEqual({
      model: "m1",
      messages: [
        { role: "system", content: "You are a director." },
        { role: "user", content: "Pitch it." },
      ],
      temperature: 0.7,
      max_completion_tokens: 800,
      response_format: { type: "json_object" },
    });
  });

  it("compatible servers get max_tokens; Hugging Face skips json mode; keyless local servers send no auth", async () => {
    const ok = () => ({ status: 200, body: { choices: [{ message: { content: "{}" } }] } });
    const local = fakeFetch(ok);
    await new OpenAICompatibleAdapter("openai_compatible").chat(
      { apiKey: "", baseUrl: "http://127.0.0.1:11434/v1", fetch: local.fetch },
      request,
    );
    expect(bodies(local.requests, local.fetch as never)[0]).toMatchObject({
      max_tokens: 800,
      response_format: { type: "json_object" },
    });
    expect(local.requests[0]!.headers.authorization).toBeUndefined();

    const hf = fakeFetch(ok);
    await new HuggingFaceAdapter().chat(
      { apiKey: KEY, baseUrl: "https://router.huggingface.co/v1", fetch: hf.fetch },
      request,
    );
    expect(bodies(hf.requests, hf.fetch as never)[0]).not.toHaveProperty("response_format");
  });

  it("omits temperature and token limits when not given", async () => {
    const { fetch } = fakeFetch(() => ({
      status: 200,
      body: { choices: [{ message: { content: "x" } }] },
    }));
    await new OpenAICompatibleAdapter("groq").chat(
      { apiKey: KEY, baseUrl: "https://api.groq.com/openai/v1", fetch },
      { model: "m", messages: [{ role: "user", content: "hi" }] },
    );
    expect(bodies([], fetch as never)[0]).toEqual({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("Anthropic: messages API with system, version header and usage", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        model: "claude-x",
        content: [
          { type: "text", text: '{"a":' },
          { type: "text", text: "1}" },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 30, output_tokens: 9 },
      },
    }));
    const result = await new AnthropicAdapter().chat(
      { apiKey: KEY, baseUrl: "https://api.anthropic.com/v1", fetch },
      request,
    );
    expect(result).toEqual({
      text: '{"a":1}',
      model: "claude-x",
      inputTokens: 30,
      outputTokens: 9,
      finishReason: "end_turn",
    });
    expect(requests[0]).toMatchObject({
      url: "https://api.anthropic.com/v1/messages",
      headers: { "x-api-key": KEY, "anthropic-version": ANTHROPIC_VERSION },
    });
    expect(bodies(requests, fetch as never)[0]).toEqual({
      model: "m1",
      max_tokens: 800,
      messages: [{ role: "user", content: "Pitch it." }],
      system: "You are a director.",
      temperature: 0.7,
    });
  });

  it("Gemini: generateContent with JSON mime type and key header", async () => {
    const { fetch, requests } = fakeFetch(() => ({
      status: 200,
      body: {
        modelVersion: "gemini-x",
        candidates: [{ content: { parts: [{ text: "{}" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 },
      },
    }));
    const result = await new GeminiAdapter().chat(
      { apiKey: KEY, baseUrl: "https://generativelanguage.googleapis.com/v1beta", fetch },
      { ...request, model: "models/gemini-flash" },
    );
    expect(result).toMatchObject({
      text: "{}",
      inputTokens: 7,
      outputTokens: 2,
      finishReason: "stop",
    });
    expect(requests[0]!.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash:generateContent",
    );
    expect(requests[0]!.url).not.toContain(KEY);
    expect(requests[0]!.headers["x-goog-api-key"]).toBe(KEY);
    expect(bodies(requests, fetch as never)[0]).toEqual({
      contents: [{ role: "user", parts: [{ text: "Pitch it." }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.7,
        maxOutputTokens: 800,
      },
      systemInstruction: { parts: [{ text: "You are a director." }] },
    });
  });

  it("maps multimodal content parts without changing string behaviour", async () => {
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image", mimeType: "image/png", base64: "aGVsbG8=" },
        ],
      },
    ];
    const ok = () => ({ status: 200, body: { choices: [{ message: { content: "ok" } }] } });

    const openai = fakeFetch(ok);
    await new OpenAICompatibleAdapter("openai").chat(
      { apiKey: KEY, baseUrl: "https://api.openai.com/v1", fetch: openai.fetch },
      { model: "m1", messages },
    );
    expect(bodies(openai.requests, openai.fetch as never)[0]).toEqual({
      model: "m1",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
          ],
        },
      ],
    });

    const gemini = fakeFetch(() => ({
      status: 200,
      body: { candidates: [{ content: { parts: [{ text: "ok" }] } }] },
    }));
    await new GeminiAdapter().chat(
      {
        apiKey: KEY,
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        fetch: gemini.fetch,
      },
      { model: "gemini-flash", messages },
    );
    expect(bodies(gemini.requests, gemini.fetch as never)[0]).toEqual({
      contents: [
        {
          role: "user",
          parts: [
            { text: "What is this?" },
            { inlineData: { mimeType: "image/png", data: "aGVsbG8=" } },
          ],
        },
      ],
      generationConfig: {},
    });

    const anthropic = fakeFetch(() => ({
      status: 200,
      body: { content: [{ type: "text", text: "ok" }] },
    }));
    await new AnthropicAdapter().chat(
      { apiKey: KEY, baseUrl: "https://api.anthropic.com/v1", fetch: anthropic.fetch },
      { model: "m1", messages },
    );
    expect(bodies(anthropic.requests, anthropic.fetch as never)[0]).toEqual({
      model: "m1",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
            },
          ],
        },
      ],
    });
  });

  it("maps errors and empty responses without leaking the key", async () => {
    const bad = fakeFetch(() => ({ status: 401, body: { error: KEY } }));
    const error = await new OpenAICompatibleAdapter("deepseek")
      .chat({ apiKey: KEY, baseUrl: "https://api.deepseek.com/v1", fetch: bad.fetch }, request)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).status).toBe("invalid_key");
    expect((error as ProviderError).message).not.toContain(KEY);

    const empty = fakeFetch(() => ({ status: 200, body: { content: [] } }));
    await expect(
      new AnthropicAdapter().chat(
        { apiKey: KEY, baseUrl: "https://api.anthropic.com/v1", fetch: empty.fetch },
        request,
      ),
    ).rejects.toThrow(/empty response/);
  });

  it("is offered by every LLM provider and not by voice-only ones", () => {
    for (const id of [
      "openai",
      "anthropic",
      "gemini",
      "deepseek",
      "groq",
      "huggingface",
      "openai_compatible",
    ] as const) {
      expect(typeof getAdapter(id).chat).toBe("function");
    }
    expect(getAdapter("elevenlabs").chat).toBeUndefined();
  });
});
