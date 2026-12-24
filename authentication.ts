import { timingSafeEqual } from "node:crypto";

export async function readMcpApiKey(read: () => Promise<{ value: { apiKey?: string } }>) {
  try {
    const { apiKey } = (await read()).value;
    return typeof apiKey === "string" && apiKey.length ? apiKey : null;
  } catch { return null; }
}
export function mcpAuthentication(request: Request, apiKey: string | null): Response | null {
  if (!apiKey) return Response.json({ error: "MCP authentication is not configured" }, { status: 503 });
  const supplied = Buffer.from(request.headers.get("authorization") ?? ""), expected = Buffer.from(`Bearer ${apiKey}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected) ? null : Response.json({ error: "Unauthorized" }, { status: 401 });
}
