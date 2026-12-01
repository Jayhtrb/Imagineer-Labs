import { describe, expect, it } from "vitest";
import { assertPublicEndpoint, isPrivateAddress, UnsafeEndpointError } from "./url-guard";

const strict = (addresses: string[]) => ({
  allowPrivate: false,
  resolver: async () => addresses,
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
  ])("blocks %s", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "104.18.6.192", "2606:4700::6810:6c0"])("allows %s", (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("assertPublicEndpoint", () => {
  it("normalises public https endpoints", async () => {
    await expect(
      assertPublicEndpoint("https://llm.example.com/v1/?x=1#frag", strict(["93.184.216.34"])),
    ).resolves.toBe("https://llm.example.com/v1");
  });

  it.each([
    ["http://llm.example.com/v1", /https/],
    ["https://user:pass@llm.example.com", /credentials/],
    ["https://localhost:8080", /Private/],
    ["https://metadata.google.internal", /Private/],
    ["https://169.254.169.254/latest", /Private/],
    ["https://[::1]/v1", /Private/],
    ["not a url", /valid URL/],
  ])("rejects %s", async (url, message) => {
    await expect(assertPublicEndpoint(url, strict(["93.184.216.34"]))).rejects.toThrow(message);
  });

  it("rejects hostnames that resolve to private addresses", async () => {
    await expect(
      assertPublicEndpoint("https://sneaky.example.com", strict(["93.184.216.34", "10.0.0.5"])),
    ).rejects.toBeInstanceOf(UnsafeEndpointError);
  });

  it("rejects unresolvable hostnames", async () => {
    await expect(
      assertPublicEndpoint("https://nope.example.com", {
        allowPrivate: false,
        resolver: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toThrow(/resolved/);
  });

  it("allows private http endpoints only when explicitly enabled", async () => {
    await expect(
      assertPublicEndpoint("http://127.0.0.1:11434/v1", { allowPrivate: true }),
    ).resolves.toBe("http://127.0.0.1:11434/v1");
  });
});
