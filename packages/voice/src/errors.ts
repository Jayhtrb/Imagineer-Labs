import { ProviderError } from "@imagineer/providers";

export type VoiceErrorCode =
  | "invalid_key"
  | "quota_exceeded"
  | "rate_limited"
  | "unreachable"
  | "invalid_request"
  | "voice_not_found"
  | "unsupported"
  | "error";

const MESSAGES: Record<VoiceErrorCode, string> = {
  invalid_key: "The voice provider rejected the API key.",
  quota_exceeded: "The voice provider's character quota is used up.",
  rate_limited: "The voice provider is rate-limiting requests. Try again shortly.",
  unreachable: "The voice provider could not be reached.",
  invalid_request: "The voice provider rejected the request.",
  voice_not_found: "That voice is not available for this connection.",
  unsupported: "This provider does not support that operation.",
  error: "The voice provider returned an unexpected error.",
};

/** Normalised, user-safe voice error. `retryable` tells queues whether to try again. */
export class VoiceError extends Error {
  readonly code: VoiceErrorCode;
  readonly retryable: boolean;
  /** Provider's request id for the failed call, when it returned one. */
  providerRequestId?: string;

  constructor(code: VoiceErrorCode, message = MESSAGES[code]) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
    this.retryable = code === "rate_limited" || code === "unreachable" || code === "error";
  }
}

/** Maps HTTP-level provider errors (already redacted) to voice errors. */
export function toVoiceError(error: unknown): VoiceError {
  if (error instanceof VoiceError) return error;
  if (error instanceof ProviderError) {
    const detail = (error.detail ?? "").toLowerCase();
    if (/quota_exceeded|quota exceeded|insufficient_quota|exceeds your quota/.test(detail))
      return new VoiceError("quota_exceeded");
    if (/voice_not_found|voice not found|voice_does_not_exist/.test(detail))
      return new VoiceError("voice_not_found");
    if (error.status === "invalid_key") return new VoiceError("invalid_key");
    if (error.status === "rate_limited") return new VoiceError("rate_limited");
    if (error.status === "unreachable") {
      return error.httpStatus === 404
        ? new VoiceError("voice_not_found")
        : new VoiceError("unreachable", error.message);
    }
    if (error.httpStatus === 400 || error.httpStatus === 422)
      return new VoiceError("invalid_request");
    return new VoiceError("error");
  }
  return new VoiceError("error");
}
