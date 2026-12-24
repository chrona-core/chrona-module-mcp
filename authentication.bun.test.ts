import { expect, test } from "bun:test";
import { mcpAuthentication, readMcpApiKey } from "./authentication";

test("MCP checks its own client key before JSON-RPC dispatch", () => {
  const request = (key?: string) => new Request("http://localhost/api/mcp", { headers: key ? { authorization: `Bearer ${key}` } : {} });
  expect(mcpAuthentication(request(), null)?.status).toBe(503);
  expect(mcpAuthentication(request(), "local-key")?.status).toBe(401);
  expect(mcpAuthentication(request("different-key"), "local-key")?.status).toBe(401);
  expect(mcpAuthentication(request("local-key"), "local-key")).toBeNull();
});

test("[MCP-019] missing, withdrawn or malformed credentials give no client authorization", async () => {
  for (const value of [{}, { apiKey: "" }]) expect(await readMcpApiKey(async () => ({ value }))).toBeNull();
  expect(await readMcpApiKey(async () => { throw Error("unavailable"); })).toBeNull();
  expect(await readMcpApiKey(async () => ({ value: { apiKey: "synthetic-client-only" } }))).toBe("synthetic-client-only");
});
