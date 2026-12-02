import { ProviderError } from "@imagineer/providers";
import { ImageGenerationError, imageErrorFromHttp, toImageError } from "../errors";
import { IMAGE_LIMITS } from "../validate";

/** Image generation is slow (seconds to minutes); generous, but bounded. */
export const IMAGE_REQUEST_TIMEOUT_MS = 180_000;

/** Maps transport failures from the shared HTTP helper to normalized codes. */
export function fromTransportError(error: unknown): ImageGenerationError {
  if (error instanceof ImageGenerationError) return error;
  if (error instanceof ProviderError) {
    if (error.timedOut) return new ImageGenerationError("timeout");
    if (error.httpStatus) return imageErrorFromHttp(error.httpStatus, error.detail ?? "");
    // The shared helper reports an unparseable 2xx body as a generic error.
    if (/not valid JSON/.test(error.message))
      return new ImageGenerationError(
        "invalid_response",
        "The provider returned a response that isn't JSON.",
      );
    return new ImageGenerationError(
      error.status === "unreachable" ? "unreachable" : "provider_error",
      undefined,
      {
        detail: error.message,
      },
    );
  }
  return toImageError(error);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Decodes provider base64 strictly: right alphabet, padded length, and an
 * upper bound before decoding (so a hostile response can't exhaust memory).
 */
export function decodeBase64Image(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length === 0)
    throw new ImageGenerationError("invalid_response", "The provider returned no image data.");
  const compact = value.replace(/\s+/g, "");
  if (compact.length % 4 !== 0 || !BASE64.test(compact))
    throw new ImageGenerationError(
      "invalid_response",
      "The provider's image data isn't valid base64.",
    );
  if ((compact.length / 4) * 3 > IMAGE_LIMITS.maxBytes + 3)
    throw new ImageGenerationError(
      "invalid_image",
      "The provider returned an image larger than 20 MB.",
    );
  const binary = atob(compact);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

export const str = (v: unknown, max = 200): string | undefined =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined;
