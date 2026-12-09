import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function readMcpApiKey(dataDir: string): Promise<string | null> {
  let text: string;
  try { text = await readFile(join(dataDir, "mcp-host.json"), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    console.error(JSON.stringify({ component: "mcp", event: "authentication_unconfigured", error: "mcp-host.json is absent" }));
    return null;
  }
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || typeof (value as { apiKey?: unknown }).apiKey !== "string" || !(value as { apiKey: string }).apiKey) throw new Error("MCP apiKey is required");
  return (value as { apiKey: string }).apiKey;
}
export function mcpAuthentication(request: Request, apiKey: string | null): Response | null {
  if (!apiKey) return Response.json({ error: "MCP authentication is not configured" }, { status: 503 });
  const supplied = Buffer.from(request.headers.get("authorization") ?? ""), expected = Buffer.from(`Bearer ${apiKey}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected) ? null : Response.json({ error: "Unauthorized" }, { status: 401 });
}
