import { describe, expect, it, vi } from "vitest";
import { generateEncryptionKey, parseKeyRing } from "./crypto";
import {
  ApiHubError,
  createConnection,
  recordUsage,
  removeConnection,
  testConnection,
  type DB,
} from "./service";

const WS = "11111111-1111-4111-8111-111111111111";
const CRED = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const SECRET = "sk-proj-THIS-IS-A-SECRET-KEY-abcd";

interface Call {
  kind: "rpc" | "insert" | "select" | "delete";
  name: string;
  payload?: unknown;
}

/** Minimal stand-in for the Supabase client: records calls, answers from handlers. */
function fakeDb(handlers: {
  rpc?: (name: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown };
  table?: (table: string, op: string) => { data?: unknown; error?: unknown };
}) {
  const calls: Call[] = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ kind: "rpc", name, payload: args });
      return { data: null, error: null, ...handlers.rpc?.(name, args) };
    }),
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: USER } } })) },
    from: (table: string) => {
      let op = "select";
      const result = () => ({ data: [], error: null, ...handlers.table?.(table, op) });
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        lte: () => builder,
        order: () => builder,
        maybeSingle: async () => result(),
        single: async () => result(),
        insert: (payload: unknown) => {
          op = "insert";
          calls.push({ kind: "insert", name: table, payload });
          return builder;
        },
        delete: () => {
          op = "delete";
          calls.push({ kind: "delete", name: table });
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) => resolve(result()),
      };
      return builder;
    },
  };
  return { db: db as unknown as DB, calls };
}

const keyRing = parseKeyRing(`v1:${generateEncryptionKey()}`)!;

describe("createConnection", () => {
  it("encrypts the key and never sends plaintext to the database", async () => {
    let stored: Record<string, unknown> = {};
    const { db, calls } = fakeDb({
      rpc: (_name, args) => {
        stored = args;
        return {};
      },
    });

    const id = await createConnection(
      db,
      { workspaceId: WS, provider: "openai", label: "Prod", apiKey: `  ${SECRET}  ` },
      { keyRing, newId: () => CRED },
    );

    expect(id).toBe(CRED);
    expect(calls[0]?.name).toBe("create_api_credential");
    expect(JSON.stringify(calls)).not.toContain(SECRET);
    expect(stored).toMatchObject({
      p_id: CRED,
      p_workspace_id: WS,
      p_key_hint: "sk-…abcd",
      p_key_id: "v1",
    });
    expect(stored).not.toHaveProperty("p_base_url");
  });

  it("validates custom endpoints before storing anything", async () => {
    const { db, calls } = fakeDb({});
    await expect(
      createConnection(
        db,
        {
          workspaceId: WS,
          provider: "openai_compatible",
          label: "Local",
          apiKey: SECRET,
          baseUrl: "http://10.0.0.1/v1",
        },
        { keyRing, endpointPolicy: { allowPrivate: false } },
      ),
    ).rejects.toThrow(/https/);
    expect(calls).toHaveLength(0);
  });

  it("refuses to store keys when encryption is not configured", async () => {
    const { db } = fakeDb({});
    await expect(
      createConnection(
        db,
        { workspaceId: WS, provider: "groq", label: "x", apiKey: SECRET },
        { keyRing: null },
      ),
    ).rejects.toMatchObject({ code: "not_configured" });
  });

  it("maps database permission errors to safe messages", async () => {
    const { db } = fakeDb({
      rpc: () => ({ error: { code: "42501", message: "internal detail" } }),
    });
    const error = await createConnection(
      db,
      { workspaceId: WS, provider: "groq", label: "x", apiKey: SECRET },
      { keyRing },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiHubError);
    expect((error as ApiHubError).code).toBe("forbidden");
    expect((error as ApiHubError).message).not.toContain("internal detail");
  });
});

describe("testConnection", () => {
  it("decrypts server-side, calls the provider, records the result and usage", async () => {
    // Encrypt through createConnection so the AAD binding matches.
    let stored: Record<string, string> = {};
    const setup = fakeDb({
      rpc: (_n, args) => {
        stored = args as Record<string, string>;
        return {};
      },
    });
    await createConnection(
      setup.db,
      { workspaceId: WS, provider: "anthropic", label: "Claude", apiKey: SECRET },
      { keyRing, newId: () => CRED },
    );

    const { db, calls } = fakeDb({
      rpc: (name) =>
        name === "get_api_credential_secret"
          ? {
              data: [
                {
                  credential_id: CRED,
                  workspace_id: WS,
                  provider: "anthropic",
                  base_url: null,
                  ciphertext: stored.p_ciphertext,
                  iv: stored.p_iv,
                  auth_tag: stored.p_auth_tag,
                  key_id: stored.p_key_id,
                },
              ],
            }
          : {},
    });
    const providerFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("x-api-key")).toBe(SECRET);
      return new Response(JSON.stringify({ data: [{ id: "claude-x" }], has_more: false }), {
        status: 200,
      });
    });

    const outcome = await testConnection(db, CRED, {
      keyRing,
      fetch: providerFetch as unknown as typeof fetch,
    });

    expect(outcome).toMatchObject({ status: "healthy", modelsCount: 1 });
    expect(providerFetch).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models?limit=100",
      expect.anything(),
    );
    const record = calls.find((c) => c.name === "record_api_credential_test");
    expect(record?.payload).toMatchObject({ p_status: "healthy", p_models: [{ id: "claude-x" }] });
    const usage = calls.find((c) => c.kind === "insert" && c.name === "api_usage_events");
    expect(usage?.payload).toMatchObject({
      operation: "connection_test",
      succeeded: true,
      provider: "anthropic",
      created_by: USER,
    });
    // The decrypted key is only used for the outbound request.
    expect(JSON.stringify(calls)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it("records an error status when the stored key cannot be decrypted", async () => {
    const otherRing = parseKeyRing(`v9:${generateEncryptionKey()}`)!;
    const { db, calls } = fakeDb({
      rpc: (name) =>
        name === "get_api_credential_secret"
          ? {
              data: [
                {
                  credential_id: CRED,
                  workspace_id: WS,
                  provider: "openai",
                  base_url: null,
                  ciphertext: "AAAA",
                  iv: "AAAAAAAAAAAAAAAA",
                  auth_tag: "AAAAAAAAAAAAAAAAAAAAAA==",
                  key_id: "v1",
                },
              ],
            }
          : {},
    });
    const outcome = await testConnection(db, CRED, { keyRing: otherRing });
    expect(outcome.status).toBe("error");
    expect(calls.find((c) => c.name === "record_api_credential_test")?.payload).toMatchObject({
      p_status: "error",
    });
  });
});

describe("recordUsage", () => {
  it("estimates cost from the pricing table", async () => {
    const { db, calls } = fakeDb({
      table: (table, op) =>
        table === "api_model_pricing" && op === "select"
          ? {
              data: [
                {
                  model_pattern: "gpt-x*",
                  input_per_million_usd: "2",
                  output_per_million_usd: "8",
                },
              ],
            }
          : {},
    });
    await recordUsage(db, {
      workspaceId: WS,
      credentialId: CRED,
      provider: "openai",
      model: "gpt-x-mini",
      operation: "chat.completion",
      succeeded: true,
      inputTokens: 1000,
      outputTokens: 500,
    });
    expect(calls.find((c) => c.kind === "insert")?.payload).toMatchObject({ cost_usd: 0.006 });
  });

  it("stores null cost for unpriced models", async () => {
    const { db, calls } = fakeDb({});
    await recordUsage(db, {
      workspaceId: WS,
      credentialId: null,
      provider: "groq",
      model: "mystery",
      operation: "chat.completion",
      succeeded: true,
      inputTokens: 10,
    });
    expect(calls.find((c) => c.kind === "insert")?.payload).toMatchObject({ cost_usd: null });
  });
});

describe("recordUsage for images", () => {
  it("records image counts unpriced even when token prices exist, and returns the event id", async () => {
    const { db, calls } = fakeDb({
      table: (table, op) =>
        table === "api_model_pricing"
          ? {
              data: [
                {
                  model_pattern: "gpt-image*",
                  input_per_million_usd: "5",
                  output_per_million_usd: "40",
                },
              ],
            }
          : op === "insert"
            ? { data: { id: 42 } }
            : {},
    });
    const id = await recordUsage(db, {
      workspaceId: WS,
      credentialId: CRED,
      provider: "openai",
      model: "gpt-image-1",
      operation: "images.generate",
      succeeded: true,
      outputTokens: 3,
      unit: "images",
    });
    expect(id).toBe(42);
    expect(calls.find((c) => c.kind === "insert")?.payload).toMatchObject({
      unit: "images",
      output_tokens: 3,
      cost_usd: null,
    });
  });
});

describe("removeConnection", () => {
  it("reports when RLS removed nothing", async () => {
    const { db } = fakeDb({ table: () => ({ data: [] }) });
    await expect(removeConnection(db, CRED)).rejects.toMatchObject({ code: "forbidden" });
  });
});
