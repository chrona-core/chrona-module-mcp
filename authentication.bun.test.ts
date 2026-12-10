import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpAuthentication, readMcpApiKey } from "./authentication";

test("MCP checks its own client key before JSON-RPC dispatch", () => {
  const request = (key?: string) => new Request("http://localhost/api/mcp", { headers: key ? { authorization: `Bearer ${key}` } : {} });
  expect(mcpAuthentication(request(), null)?.status).toBe(503);
  expect(mcpAuthentication(request(), "local-key")?.status).toBe(401);
  expect(mcpAuthentication(request("different-key"), "local-key")?.status).toBe(401);
  expect(mcpAuthentication(request("local-key"), "local-key")).toBeNull();
});

test("[MCP-019] authentication distinguishes malformed config and read errors", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "chrona-mcp-auth-"));
  const config = join(dataDir, "mcp-host.json");
  try {
    await mkdir(config);
    await expect(readMcpApiKey(dataDir)).rejects.toMatchObject({ code: "EISDIR" });
    await rm(config, { recursive: true });
    await writeFile(config, "{", { mode: 0o600 });
    await expect(readMcpApiKey(dataDir)).rejects.toBeInstanceOf(SyntaxError);
    for (const malformed of [null, {}, { apiKey: "" }, { apiKey: 123 }]) {
      await writeFile(config, JSON.stringify(malformed));
      await expect(readMcpApiKey(dataDir)).rejects.toThrow("MCP apiKey is required");
    }
    await writeFile(config, JSON.stringify({ apiKey: "synthetic-client-only" }));
    expect(await readMcpApiKey(dataDir)).toBe("synthetic-client-only");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
