import { defineModule } from "chrona";

export default defineModule({
  name: "mcp",
  version: "0.1.0",
  description: "Owner MCP endpoint at /api/mcp using current routed contracts and app-owned conversations.",

  runtime: { keepAlive: true, listen: "/api/mcp" },

  permissions: { uses: ["*"] },

  data: { schema: 1, storage: { conversations: { kind: "tree", area: "data" } } },

  secrets: { mcp_client: { fields: { apiKey: { label: "MCP client token" } } } },

  build: { tests: ["test.ts"] },

  metadata: {
    schema: 1,
    title: "MCP",
    titleZh: "MCP",
    description: "为所有者的 Agent 提供经过认证的 MCP 端点。",
    descriptionEn: "Expose an authenticated MCP endpoint for the owner’s agents.",
    category: "Developer tools",
    categoryZh: "开发工具",
    icon: "plug"
  },
});
