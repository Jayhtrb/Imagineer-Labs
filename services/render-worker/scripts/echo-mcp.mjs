#!/usr/bin/env node
/**
 * Minimal MCP server used to verify the connector pipeline end to end.
 * Tools: echo (text) and make_image (a 64x64 PNG).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAZElEQVR4nO3PQQ3AIADAQEgwgUX8/5kIHpclPQXtvGePP1s64FUDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oD2gfkAgKAAUILrgAAAABJRU5ErkJggg==";

const server = new McpServer({ name: "imagineer-echo-fixture", version: "1.0.0" });

server.tool("echo", "Echo the given text back.", { text: z.string() }, async ({ text }) => ({
  content: [{ type: "text", text: `echo: ${text}` }],
}));

server.tool("make_image", "Return a small orange PNG.", {}, async () => ({
  content: [{ type: "image", data: PNG, mimeType: "image/png" }],
}));

await server.connect(new StdioServerTransport());
