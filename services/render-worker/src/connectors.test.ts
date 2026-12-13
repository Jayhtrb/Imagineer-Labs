import { describe, expect, it } from "vitest";
import {
  compactTools,
  resolveEnvPlaceholders,
  resolveHttpConfig,
  resolveStdioConfig,
} from "./connectors";

const env = { BLENDER_HOST: "127.0.0.1", MCP_TOKEN: "secret-token" };

describe("connector config resolution", () => {
  it("resolves ${ENV:NAME} placeholders from the worker environment", () => {
    expect(resolveEnvPlaceholders("host=${ENV:BLENDER_HOST} token=${ENV:MCP_TOKEN}", env)).toBe(
      "host=127.0.0.1 token=secret-token",
    );
    expect(resolveEnvPlaceholders("${ENV:MISSING}", env)).toBe("");
  });

  it("builds stdio config with resolved args and env", () => {
    const result = resolveStdioConfig(
      {
        command: "uvx",
        args: ["blender-mcp", "--host", "${ENV:BLENDER_HOST}"],
        env: { TOKEN: "${ENV:MCP_TOKEN}" },
      },
      env,
    );
    expect(result.command).toBe("uvx");
    expect(result.args).toEqual(["blender-mcp", "--host", "127.0.0.1"]);
    expect(result.env).toEqual({ TOKEN: "secret-token" });
  });

  it("rejects a stdio config without a command", () => {
    expect(() => resolveStdioConfig({}, env)).toThrow(/command/i);
  });

  it("builds http config and rejects non-http URLs", () => {
    const result = resolveHttpConfig(
      { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${ENV:MCP_TOKEN}" } },
      env,
    );
    expect(result.url.toString()).toBe("https://mcp.example.com/mcp");
    expect(result.headers.Authorization).toBe("Bearer secret-token");
    expect(() => resolveHttpConfig({ url: "file:///etc/passwd" }, env)).toThrow(/http/i);
    expect(() => resolveHttpConfig({ url: "not a url" }, env)).toThrow(/invalid/i);
  });

  it("compacts tool definitions and caps their count", () => {
    const tools = compactTools(
      Array.from({ length: 250 }, (_, index) => ({
        name: `tool-${index}`,
        description: "x".repeat(900),
        inputSchema: { type: "object" },
      })),
    );
    expect(tools).toHaveLength(200);
    expect(tools[0]!.description).toHaveLength(600);
  });
});
