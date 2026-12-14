import { describe, expect, it } from "vitest";
import {
  isTestProviderOutput,
  isTestProviderReference,
  isTestProviderValue,
  providerClass,
} from "../provider-safety";

describe("provider safety classification", () => {
  it("separates production providers from mock/test providers", () => {
    expect(isTestProviderValue("openai")).toBe(false);
    expect(isTestProviderValue("gemini")).toBe(false);
    expect(isTestProviderValue("elevenlabs")).toBe(false);
    expect(isTestProviderValue("local-render-worker")).toBe(false);
    expect(isTestProviderValue("mock")).toBe(true);
    expect(isTestProviderValue("test")).toBe(true);
    expect(isTestProviderValue("fake")).toBe(true);
    expect(isTestProviderValue("mock-v1")).toBe(true);
    expect(isTestProviderValue("model:mock:mock-v1")).toBe(true);
    expect(isTestProviderValue("mock-image-1")).toBe(true);
    expect(isTestProviderValue("mock-director-1")).toBe(true);
    expect(isTestProviderValue(null)).toBe(false);
    expect(isTestProviderValue("")).toBe(false);
  });

  it("classifies provider references and capability output", () => {
    expect(
      isTestProviderReference({ provider: "elevenlabs", model: "eleven_multilingual_v2" }),
    ).toBe(false);
    expect(
      isTestProviderReference({ connectionId: "mock", provider: null, model: "mock-v1" }),
    ).toBe(true);
    expect(isTestProviderReference({ entryId: "model:test:some-model", provider: "test" })).toBe(
      true,
    );
    expect(isTestProviderOutput("mock", "mock-v1")).toBe(true);
    expect(isTestProviderOutput("openai", "gpt-image-2")).toBe(false);
    expect(providerClass({ provider: "openai", model: "gpt-image-2" })).toBe("production");
    expect(providerClass({ provider: "mock", model: "mock-v1" })).toBe("test");
  });
});
