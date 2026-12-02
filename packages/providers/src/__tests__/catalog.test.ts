import { describe, expect, it } from "vitest";
import {
  isProviderId,
  keyFormatWarning,
  maskApiKey,
  PROVIDER_LIST,
  providersWithCapability,
} from "../catalog";
import { redactSecrets } from "../errors";

describe("catalog", () => {
  it("lists all providers with their capabilities", () => {
    expect(PROVIDER_LIST.map((p) => p.id)).toEqual([
      "openai",
      "anthropic",
      "gemini",
      "deepseek",
      "groq",
      "huggingface",
      "openai_compatible",
      "elevenlabs",
      "sarvam",
    ]);
    expect(providersWithCapability("voice").map((p) => p.id)).toEqual([
      "openai",
      "openai_compatible",
      "elevenlabs",
      "sarvam",
    ]);
    expect(providersWithCapability("image").map((p) => p.id)).toEqual(["openai", "gemini"]);
    expect(isProviderId("anthropic")).toBe(true);
    expect(isProviderId("mistral")).toBe(false);
  });

  it("masks keys to the known prefix and last four characters", () => {
    expect(maskApiKey("sk-ant-api03-abcdefghijklmnopWXYZ", "anthropic")).toBe("sk-ant-…WXYZ");
    expect(maskApiKey("customsecretvalue1234", "openai_compatible")).toBe("…1234");
    expect(maskApiKey("short")).toBe("••••");
  });

  it("warns softly on unexpected key formats", () => {
    expect(keyFormatWarning("groq", "gsk_abc")).toBeNull();
    expect(keyFormatWarning("groq", "sk-abc")).toContain("gsk_");
    expect(keyFormatWarning("openai_compatible", "anything")).toBeNull();
  });
});

describe("redactSecrets", () => {
  it("removes explicit secrets and key-shaped tokens", () => {
    const text = redactSecrets(
      "key mysecretvalue failed; also sk-abcdefghijklmnop and Bearer abc.def",
      "mysecretvalue",
    );
    expect(text).not.toContain("mysecretvalue");
    expect(text).not.toContain("sk-abcdefghijklmnop");
    expect(text).not.toContain("abc.def");
  });
});
