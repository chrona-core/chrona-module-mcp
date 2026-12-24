export const buildConfig = {
  "steps": [
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "index.ts",
      "inputs": [
        "agent-conversations.ts",
        "app-overview.ts",
        "authentication.ts",
        "bun.lock",
        "delivery.ts",
        "index.ts",
        "package.json",
        "redaction.ts",
        "validation.ts"
      ],
      "outputs": ["index.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "test.ts",
      "inputs": [
        "bun.lock",
        "package.json",
        "test.ts"
      ],
      "outputs": ["test.ts"]
    }
  ]
};
