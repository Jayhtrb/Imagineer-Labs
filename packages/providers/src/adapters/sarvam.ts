import { ProviderError } from "../errors";
import { joinUrl, request } from "../http";
import type { DiscoveredModel, ProviderRequestContext } from "../types";
import { BaseAdapter } from "./base";

/** Sarvam's documented text-to-speech models (no model-list endpoint exists). */
export const SARVAM_TTS_MODELS: readonly DiscoveredModel[] = [
  { id: "bulbul:v3", displayName: "Bulbul v3", ownedBy: "sarvam" },
  { id: "bulbul:v4-flash", displayName: "Bulbul v4 Flash", ownedBy: "sarvam" },
];

/**
 * API Hub adapter for Sarvam AI (`api-subscription-key` header).
 *
 * Sarvam documents no key-check, account or model-list endpoint, so the test
 * sends a deliberately invalid text-to-speech request (empty text). Sarvam
 * authenticates before validating — an unknown key gets 403
 * `invalid_api_key_error` even for an invalid body — so a 400/422 validation
 * error proves the key was accepted, without generating audio or spending
 * credits.
 */
export class SarvamAdapter extends BaseAdapter {
  readonly id = "sarvam" as const;

  async listModels(ctx: ProviderRequestContext): Promise<DiscoveredModel[]> {
    try {
      await request(ctx, joinUrl(ctx.baseUrl, "text-to-speech"), {
        method: "POST",
        headers: { "api-subscription-key": ctx.apiKey },
        body: { text: "", language_code: "en-IN", model: "bulbul:v4-flash" },
      });
    } catch (error) {
      if (error instanceof ProviderError) {
        const code = sarvamErrorCode(error.detail);
        if (code === "invalid_api_key_error" || code === "authentication_error")
          throw new ProviderError("invalid_key", "Sarvam rejected this API key.", error.httpStatus);
        if (error.httpStatus === 400 || error.httpStatus === 422) return [...SARVAM_TTS_MODELS];
        if (error.httpStatus === 402 || code === "insufficient_quota_error")
          throw new ProviderError(
            "rate_limited",
            "The key is valid but the Sarvam account has no credits left.",
            error.httpStatus,
          );
      }
      throw error;
    }
    // An empty text was accepted (not expected) — the key still authenticated.
    return [...SARVAM_TTS_MODELS];
  }
}

/** The `error.code` of a (redacted) Sarvam error body, when present. */
export function sarvamErrorCode(detail: string | undefined): string | null {
  if (!detail) return null;
  try {
    const body = JSON.parse(detail) as { error?: { code?: unknown } };
    return typeof body.error?.code === "string" ? body.error.code : null;
  } catch {
    return /"code"\s*:\s*"([a-z_]{1,60})"/.exec(detail)?.[1] ?? null;
  }
}
