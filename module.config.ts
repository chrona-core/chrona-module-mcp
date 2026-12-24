export const moduleConfig = {
  "manifestVersion": 1,
  "version": "0.1.0",
  "name": "mcp",
  "description": "Owner MCP endpoint at /api/mcp using current routed contracts and app-owned conversations.",
  "entry": "index.ts",
  "keepAlive": true,
  "listen": "/api/mcp",
  "effects": [],
  "secrets": [{ "name": "mcp_client", "fields": [{ "name": "apiKey", "label": "MCP client token" }] }],
  "uses": [
    "*"
  ],
  "tools": [],
  "data": {
    "schema": 1
  },
  "tests": [
    "test.ts"
  ],
  "metadata": {
    "schema": 1,
    "title": "MCP",
    "titleZh": "MCP",
    "description": "为所有者的 Agent 提供经过认证的 MCP 端点。",
    "descriptionEn": "Expose an authenticated MCP endpoint for the owner’s agents.",
    "category": "Developer tools",
    "categoryZh": "开发工具",
    "icon": "plug"
  }
};
