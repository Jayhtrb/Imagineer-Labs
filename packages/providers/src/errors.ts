import type { ConnectionStatus } from "./types";

export class ProviderError extends Error {
  readonly status: Exclude<ConnectionStatus, "healthy" | "untested">;
  readonly httpStatus?: number;
  /** Redacted, truncated provider response body — for mapping, never for display. */
  readonly detail?: string;
  /** The request was aborted by its timeout (as opposed to failing to connect). */
  readonly timedOut: boolean;

  constructor(
    status: Exclude<ConnectionStatus, "healthy" | "untested">,
    message: string,
    httpStatus?: number,
    detail?: string,
    timedOut = false,
  ) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.httpStatus = httpStatus;
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

export function statusFromHttp(
  httpStatus: number,
): Exclude<ConnectionStatus, "healthy" | "untested"> {
  if (httpStatus === 401 || httpStatus === 403) return "invalid_key";
  if (httpStatus === 429) return "rate_limited";
  if (httpStatus === 404 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return "unreachable";
  }
  return "error";
}

const STATUS_MESSAGES: Record<Exclude<ConnectionStatus, "healthy" | "untested">, string> = {
  invalid_key: "The provider rejected this API key.",
  rate_limited: "The key is valid but currently rate-limited or out of quota.",
  unreachable: "The provider endpoint could not be reached.",
  error: "The provider returned an unexpected error.",
};

export function messageForStatus(
  status: Exclude<ConnectionStatus, "healthy" | "untested">,
): string {
  return STATUS_MESSAGES[status];
}

/** Removes anything that looks like a credential from text before it is stored or shown. */
export function redactSecrets(text: string, ...secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out
    .replace(/\b(sk-ant-|sk-|gsk_|hf_|AIza)[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/(bearer\s+)[^\s"']+/gi, "$1[redacted]")
    .slice(0, 300);
}
