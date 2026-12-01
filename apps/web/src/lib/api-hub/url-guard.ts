import "server-only";

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * SSRF protection for user-supplied (custom OpenAI-compatible) endpoints.
 * Requests to known providers never go through here — their URLs are fixed.
 */

export class UnsafeEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeEndpointError";
  }
}

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".corp"];

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isPrivateIPv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return PRIVATE_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (value & mask) === (ipv4ToInt(base) & mask);
  });
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "::" || lower === "::1") return true;
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped?.[1]) return isPrivateIPv4(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(lower)) return true; // hex-form mapped v4
  const first = parseInt(lower.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link local
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    lower.startsWith("64:ff9b:") || // NAT64
    lower.startsWith("2001:db8:") // documentation
  );
}

export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip.replace(/^\[|\]$/g, ""));
  if (family === 4) return isPrivateIPv4(ip);
  if (family === 6) return isPrivateIPv6(ip);
  return true; // not an IP: treat as unsafe
}

export interface EndpointPolicy {
  /** Allow http:// and private/loopback hosts (local development only). */
  allowPrivate: boolean;
  resolver?: Resolver;
}

export function endpointPolicyFromEnv(): EndpointPolicy {
  return { allowPrivate: process.env.API_HUB_ALLOW_PRIVATE_ENDPOINTS === "true" };
}

/** Parses and normalises a custom base URL without network access. */
export function normalizeBaseUrl(input: string, policy: Pick<EndpointPolicy, "allowPrivate">): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UnsafeEndpointError("Enter a valid URL, e.g. https://llm.example.com/v1");
  }
  if (url.protocol !== "https:" && !(policy.allowPrivate && url.protocol === "http:")) {
    throw new UnsafeEndpointError("Custom endpoints must use https://");
  }
  if (url.username || url.password) {
    throw new UnsafeEndpointError("Do not put credentials in the URL — use the API key field.");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

/**
 * Throws unless the URL points at a public internet host. Resolves DNS and
 * checks every address. Call right before each outbound request as well as on
 * save, to narrow DNS-rebinding windows.
 */
export async function assertPublicEndpoint(input: string, policy: EndpointPolicy): Promise<string> {
  const url = normalizeBaseUrl(input, policy);
  const normalized = url.toString().replace(/\/+$/, "");
  if (policy.allowPrivate) return normalized;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    (!host.includes(".") && isIP(host) === 0)
  ) {
    throw new UnsafeEndpointError("Private or internal hosts are not allowed.");
  }

  if (isIP(host)) {
    if (isPrivateAddress(host))
      throw new UnsafeEndpointError("Private or internal addresses are not allowed.");
    return normalized;
  }

  let addresses: string[];
  try {
    addresses = await (policy.resolver ?? defaultResolver)(host);
  } catch {
    throw new UnsafeEndpointError("The endpoint's hostname could not be resolved.");
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new UnsafeEndpointError("The endpoint resolves to a private or internal address.");
  }
  return normalized;
}
