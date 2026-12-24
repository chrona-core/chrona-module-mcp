const bunStep = { type: "bun", target: "linux-x64", toolchain: "1.4.5" };
const dependencies = ["bun.lock", "package.json"];

export const buildConfig = {
  steps: [
    {
      ...bunStep,
      entry: "index.ts",
      inputs: [...dependencies, "agent-conversations.ts", "app-overview.ts", "authentication.ts", "delivery.ts", "index.ts", "redaction.ts", "validation.ts"],
      outputs: ["index.ts"],
    },
    {
      ...bunStep,
      entry: "test.ts",
      inputs: [...dependencies, "test.ts"],
      outputs: ["test.ts"],
    },
  ],
};
