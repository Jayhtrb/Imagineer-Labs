import { redactSecrets } from "@imagineer/providers";

/** Normalized failure codes, shared by every adapter. */
export const IMAGE_ERROR_CODES = [
  "invalid_request",
  "unsupported",
  "not_enabled",
  "content_policy",
  "invalid_key",
  "rate_limited",
  "unreachable",
  "timeout",
  "invalid_response",
  "invalid_image",
  "no_image",
  "provider_error",
] as const;
export type ImageErrorCode = (typeof IMAGE_ERROR_CODES)[number];

const MESSAGES: Record<ImageErrorCode, string> = {
  invalid_request: "The image request is not valid.",
  unsupported: "This model doesn't support that option.",
  not_enabled: "Live generation with this provider isn't enabled yet.",
  content_policy: "The provider declined this prompt under its content policy.",
  invalid_key: "The provider rejected this connection's API key.",
  rate_limited: "The provider is rate-limiting this key or it is out of quota.",
  unreachable: "The provider could not be reached.",
  timeout: "The provider took too long to respond.",
  invalid_response: "The provider returned a response we couldn't use.",
  invalid_image: "The provider returned a file that isn't a valid image.",
  no_image: "The model replied without an image.",
  provider_error: "The provider returned an unexpected error.",
};

const RETRYABLE = new Set<ImageErrorCode>([
  "rate_limited",
  "unreachable",
  "timeout",
  "provider_error",
]);

export class ImageGenerationError extends Error {
  readonly code: ImageErrorCode;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  /** Redacted, truncated detail for logs — never shown verbatim to users. */
  readonly detail?: string;

  constructor(
    code: ImageErrorCode,
    message?: string,
    options: { httpStatus?: number; detail?: string } = {},
  ) {
    super(message ?? MESSAGES[code]);
    this.name = "ImageGenerationError";
    this.code = code;
    this.retryable = RETRYABLE.has(code);
    this.httpStatus = options.httpStatus;
    this.detail = options.detail ? redactSecrets(options.detail) : undefined;
  }
}

export function messageForImageError(code: ImageErrorCode): string {
  return MESSAGES[code];
}

/** Maps an HTTP failure to a normalized error (body is redacted, never echoed). */
export function imageErrorFromHttp(httpStatus: number, body = ""): ImageGenerationError {
  const lower = body.toLowerCase();
  let code: ImageErrorCode = "provider_error";
  if (
    /moderation_blocked|content_policy|safety|prohibited|blocklist/.test(lower) &&
    httpStatus < 500
  )
    code = "content_policy";
  else if (httpStatus === 401 || httpStatus === 403) code = "invalid_key";
  // 402: prepaid credits exhausted (Gemini); treated like quota, not retried by us.
  else if (httpStatus === 429 || httpStatus === 402) code = "rate_limited";
  else if (httpStatus === 408 || httpStatus === 504) code = "timeout";
  else if (httpStatus === 502 || httpStatus === 503) code = "unreachable";
  else if (httpStatus === 400 || httpStatus === 404 || httpStatus === 422) code = "invalid_request";
  return new ImageGenerationError(code, undefined, { httpStatus, detail: body });
}

/** Normalizes anything thrown by an adapter. */
export function toImageError(error: unknown): ImageGenerationError {
  if (error instanceof ImageGenerationError) return error;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    return new ImageGenerationError("timeout");
  return new ImageGenerationError("provider_error", undefined, {
    detail: error instanceof Error ? error.message : String(error),
  });
}
