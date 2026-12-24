import { strict as assert } from "node:assert";
import { startModule } from "chrona/testing";
let clientKey: string | undefined = "mcp-test-key";

type Args = Record<string, unknown>;
const calls: [string, Args][] = [];
const objectSchema = (properties: Args = {}, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const contract = (target: string, inputSchema = objectSchema(), app?: string) => ({ target, description: target, inputSchema, outputSchema: null, ...(app ? { moduleId: `${app}-id`, hash: "a".repeat(64) } : {}) });
const intentInput = objectSchema({ changes: { type: "array", items: { type: "string" }, minItems: 1 }, preserves: { type: "array", items: { type: "string" } } }, ["changes"]);
const textInput = { type: "string" };
const targetInput = objectSchema({ name: textInput, moduleId: { type: ["string", "null"] }, expectedActiveHash: { type: ["string", "null"] } }, ["name", "moduleId", "expectedActiveHash"]);
const newTarget = { name: "example", moduleId: null, expectedActiveHash: null };
const authorInputs: Record<string, Args> = {
  prepare: objectSchema({ requestKey: textInput, submitter: objectSchema({ moduleId: textInput, hash: textInput }, ["moduleId", "hash"]), target: targetInput, goal: textInput, intent: intentInput }, ["requestKey", "submitter", "target", "goal", "intent"]),
  stage: objectSchema({ name: textInput, from: textInput, to: textInput, provenance: objectSchema({ kind: { enum: ["local"] }, label: textInput }, ["kind", "label"]) }, ["name", "from", "to", "provenance"]),
  source: objectSchema({ admissionId: textInput, moduleId: textInput, hash: textInput, to: textInput }, ["admissionId", "moduleId", "hash", "to"]),
  submit: objectSchema({ admissionId: textInput, requestKey: textInput, item: objectSchema({ name: textInput, dir: textInput, intent: intentInput }, ["name", "dir", "intent"]) }, ["admissionId", "requestKey", "item"]),
  receipt: objectSchema({ receiptId: textInput }, ["receiptId"]),
};
const admissionInput = objectSchema({ submitter: objectSchema({ moduleId: { type: "string" }, hash: { type: "string", pattern: "^[a-f0-9]{64}$" } }, ["moduleId", "hash"]), target: targetInput }, ["submitter", "target"]);
const contracts = [
  contract("modules.list"), ...["settings.get", "secrets.list", "activity.records", "timers.list"].map(name => contract(name)), contract("approvals.resolve", objectSchema({ approval: { type: "string" }, decision: { enum: ["approve", "deny"] } }, ["approval", "decision"])),
  contract("files.list", objectSchema(), "files"), contract("web.today", objectSchema(), "web"), contract("notify.list", objectSchema(), "notify"),
  ...["notify", "qq"].map(app => ({ ...contract(`${app}.${app === "notify" ? "send" : "reply"}`, objectSchema(), app), policy: "ask", user: false })),
  ...["prepare", "stage", "source", "submit", "receipt"].map(name => ({
    ...contract(`author.${name}`, objectSchema({ input: authorInputs[name]! }, ["input"]), "author"),
    policy: name === "submit" ? "ask" : "allow",
  })),
  contract("author.write", objectSchema({ path: { type: "string" }, content: { type: "string" } }, ["path", "content"]), "author"),
  contract("author.read", objectSchema({ path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } }, ["path"]), "author"),
  contract("author.list", objectSchema({ path: { type: "string" } }, ["path"]), "author"),
  { ...contract("modules.admit", admissionInput), user: false },
  contract("planning.search", objectSchema({ filters: { type: "array", items: objectSchema({ state: { type: "string", enum: ["open", "done"] } }, ["state"]) } }, ["filters"]), "planning"),
  { ...contract("planning.internal", objectSchema(), "planning"), user: false },
  contract("agent.write", objectSchema({ runId: { type: "string" }, input: { type: "object", additionalProperties: true } }, ["runId", "input"])),
];
const diagnostic = { moduleId: "files-id", module: "files", runtime: { state: "connected" }, open: true };
const incident = { id: "original-failure", status: "open" };
let diagnosticsUnavailable = false;
const routed = (target: string, answer: (args: Args) => unknown = () => ({ ok: target })) => [target, (args: Args) => { calls.push([target, args]); return answer(args); }] as const;
const module = await startModule("index.ts", { stubs: Object.fromEntries([
  ["secrets.get", ({ name }: Args) => {
    assert.equal(name, "mcp_client");
    if (!clientKey) throw new Error("unavailable");
    return { value: { apiKey: clientKey } };
  }],
  routed("modules.tools", args => {
    if (args.target) {
      const requested = args.target;
      const target = typeof requested === "string" ? requested : `${String((requested as Args).moduleId).replace(/-id$/, "")}.${(requested as Args).tool}`;
      if (!contracts.some(tool => tool.target === target)) throw new Error(`Unknown target ${target}`);
      return { target: requested, outputSchema: null, admission: { visibility: ["owner"] } };
    }
    if (args.audience !== undefined) assert.equal(args.audience, "user");
    return { items: contracts.filter(tool => !(args.audience === "user" && "user" in tool && tool.user === false) && (!args.query || tool.target.includes(String(args.query)))), nextCursor: null };
  }),
  routed("modules.list", () => ({ items: [{ id: "files-id", name: "files", status: "active" }], nextCursor: null })), routed("modules.health", args => {
    if (diagnosticsUnavailable) throw new Error("Fixture diagnostics unavailable");
    return { items: args.moduleId ? args.moduleId === diagnostic.moduleId ? [{ ...diagnostic, incidents: [incident] }] : [] : [diagnostic], nextCursor: null };
  }),
  routed("agent.run", args => ({ contextId: "context-mcp", runId: args.prompt === "next" ? "run-next" : "run-mcp", status: "queued", active: true })),
  routed("agent.read", ({ runId }) => ({ run: { runId, contextId: "context-mcp", status: "finished", active: false }, items: [], nextCursor: null, ended: true, transcript: [{ at: "2026-11-08T00:00:00Z", kind: "text", text: runId === "run-next" ? "later" : "done" }], interactions: [{ id: "i1", status: "pending" }] })),
  routed("agent.write", () => ({ accepted: true })), routed("agent.stop", () => ({ runId: "run-mcp", contextId: "context-mcp", status: "finished", active: false, stopConfirmed: true })), routed("approvals.resolve"), routed("approvals.list", () => ({ items: [], nextCursor: null })), routed("activity.records", () => ({ items: [], before: null })),
  routed("planning.search", args => args), routed("files.list", () => ["file"]), routed("web.today", () => ({ approvals: [] })), routed("notify.list", () => ({ items: [] })),
  routed("author.prepare", args => ({ kind: "material-only", execution: { supported: false }, admission: { requestKey: (args.input as Args).requestKey, submitter: { moduleId: "author-id", hash: "a".repeat(64) }, target: newTarget } })),
  routed("modules.admit", args => ({ ...args, admissionId: "fixed-admission" })),
  routed("author.write"), routed("author.read", () => ({ content: "material" })), routed("author.list", () => ({ items: [] })), routed("author.stage"), routed("author.source"),
  routed("author.submit"),
  routed("author.receipt", () => ({ receiptId: "fixed-receipt", state: "submitted" })),
]) });
async function raw(body: unknown, options: { method?: string; contentType?: string; literal?: boolean } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await module.fetch("/api/mcp", { method: options.method ?? "POST", headers: { authorization: "Bearer mcp-test-key", "content-type": options.contentType ?? "application/json" }, ...(options.method === "GET" ? {} : { body: options.literal ? String(body) : JSON.stringify(body) }) });
      return { status: response.status, body: response.headers.get("content-type")?.includes("application/json") ? await response.json() : null };
    } catch (error) { if (attempt > 50) throw error; await new Promise(resolve => setTimeout(resolve, 50)); }
  }
}
const rpc = (method: string, params: unknown = {}, id: unknown = 1) => raw({ jsonrpc: "2.0", id, method, params });
const tool = async (name: string, args: unknown = {}) => (await rpc("tools/call", { name, arguments: args })).body.result;
const json = async (name: string, args: Args = {}) => {
  const result = await tool(name, args);
  assert.ok(!result.isError, result.content[0].text);
  const value = JSON.parse(result.content[0].text);
  assert.deepEqual(result.structuredContent, value !== null && typeof value === "object" && !Array.isArray(value) ? value : { value });
  return value;
};
const forwarded = () => module.calls.filter(entry => entry.method === "call" && entry.params.target !== "secrets.get");
try {
  const init = await rpc("initialize", { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  const previousCalls = calls.length;
  clientKey = "replacement";
  assert.equal((await rpc("tools/list")).status, 401);
  clientKey = undefined;
  assert.equal((await rpc("tools/list")).status, 503);
  assert.equal(calls.length, previousCalls);
  clientKey = "mcp-test-key";
  assert.match(init.body.result.instructions, /Metadata grants no admission or approval/);
  assert.equal((await raw({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.deepEqual(init.body.result.capabilities, { tools: {} });
  for (const id of [null, "string-id"]) {
    assert.deepEqual((await rpc("ping", {}, id)).body, { jsonrpc: "2.0", id, result: {} });
  }
  assert.equal((await rpc("unknown")).body.error.code, -32601);
  assert.equal((await rpc("tools/call", { name: "chrona_modules", caller: { kind: "owner" } })).body.error.code, -32602);
  for (const params of [[], null, "wrong"]) assert.equal((await rpc("tools/list", params)).body.error.code, -32600);
  for (const value of [null, [], {}, { method: "ping", id: 1 }, { jsonrpc: "1.0", method: "ping", id: 1 }, { jsonrpc: "2.0", method: "ping", id: {} }, { jsonrpc: "2.0", method: "ping", id: true }, { jsonrpc: "2.0", method: "ping", id: 1, caller: "owner" }]) assert.equal((await raw(value)).body.error.code, -32600);
  assert.equal((await raw("{", { literal: true })).body.error.code, -32700);
  assert.equal((await raw({}, { contentType: "text/plain" })).status, 415);
  assert.equal((await raw({}, { method: "GET" })).status, 405);
  assert.equal((await rpc("initialize", { protocolVersion: "x" })).body.error.code, -32602);
  const listed = (await rpc("tools/list")).body.result.tools;
  const names = listed.map((entry: { name: string }) => entry.name);
  for (const name of ["chrona_module_tools", "chrona_module_reference", "chrona_module_call", "chrona_chat"]) assert.ok(names.includes(name));
  for (const name of ["chrona_build", "chrona_module_catalog", "chrona_module_install", "chrona_module_permissions", "chrona_app_settings"]) assert.ok(!names.includes(name));
  assert.ok(!names.includes("chrona_approval_resolve"));
  assert.equal(listed.find((entry: { name: string }) => entry.name === "chrona_module_call").annotations, undefined);
  assert.equal(listed.find((entry: { name: string }) => entry.name === "chrona_run_answer").annotations.destructiveHint, true);
  assert.ok(listed.every((entry: { inputSchema: Args }) => entry.inputSchema?.type === "object"));
  const response = await tool("chrona_modules");
  assert.equal(response.content[0].type, "text");
  assert.equal(typeof response.content[0].text, "string");
  assert.deepEqual(await json("chrona_modules"), [{ id: "files-id", name: "files", status: "active" }]);
  assert.deepEqual((await json("chrona_module_reference", { target: "author.prepare" })).target, { moduleId: "author", tool: "prepare" });
  assert.equal((await json("chrona_module_reference")).length, contracts.length);
  const overview = await json("chrona_app", { module: "files" });
  assert.equal(overview.kind, "app"); assert.equal(overview.app.id, "files-id"); assert.equal(overview.tools[0].target, "files.list"); assert.deepEqual(overview.diagnostics, { ...diagnostic, incidents: [incident] });
  assert.equal(overview.truncated, false);
  assert.equal((await json("chrona_system_apps", { module: "modules" })).tools[0].target, "modules.list");
  assert.deepEqual((await json("chrona_system_apps")).map((entry: Args) => entry.name), ["modules", "approvals", "settings", "secrets", "activity", "timers"]);
  const withoutTimers = contracts.splice(contracts.findIndex(tool => tool.target === "timers.list"), 1);
  assert.equal((await json("chrona_system_apps")).some((entry: Args) => entry.name === "timers"), false);
  assert.match((await tool("chrona_system_apps", { module: "timers" })).content[0].text, /^not_found:/);
  contracts.push(...withoutTimers);
  for (const [name, args] of [["chrona_app", { module: "absent" }], ["chrona_module_reference", { target: "files.missing" }]] as const) {
    assert.equal((await tool(name, args)).isError, true);
  }
  assert.deepEqual(await json("chrona_today"), { approvals: [] });
  assert.deepEqual(await json("chrona_notifications"), { items: [] });
  for (const [name, target] of [["chrona_today", "web.today"], ["chrona_notifications", "notify.list"]] as const) {
    const gone = contracts.splice(contracts.findIndex(tool => tool.target === target), 1);
    const before = calls.filter(([called]) => called === target).length;
    const unavailable = await tool(name);
    assert.equal(unavailable.isError, true);
    assert.match(unavailable.content[0].text, /^not_found:/);
    assert.equal(calls.filter(([called]) => called === target).length, before);
    contracts.push(...gone);
  }
  assert.deepEqual(await json("chrona_module_diagnostics"), [diagnostic]);
  assert.deepEqual(calls.at(-1), ["modules.health", { detail: false }]);
  assert.deepEqual(await json("chrona_module_diagnostics", { moduleId: "files-id" }), [{ ...diagnostic, incidents: [incident] }]);
  assert.deepEqual(calls.at(-1), ["modules.health", { moduleId: "files-id", detail: true }]);
  assert.deepEqual(await json("chrona_module_diagnostics", { moduleId: "missing" }), []);
  diagnosticsUnavailable = true;
  const failedDiagnostics = await tool("chrona_module_diagnostics", { moduleId: "files-id" });
  assert.equal(failedDiagnostics.isError, true);
  assert.match(failedDiagnostics.content[0].text, /Fixture diagnostics unavailable/);
  diagnosticsUnavailable = false;
  assert.deepEqual(await json("chrona_activity"), { items: [], before: null });

  const beforeInvalid = forwarded().length;
  for (const [name, args] of [
    ["chrona_sessions", { status: "other" }], ["chrona_sessions", { source: "build" }],
    ["chrona_session_update", { sessionId: "x", status: "active" }], ["chrona_session_messages", { sessionId: "x", limit: 0 }],
    ["chrona_module_call", { name: "files.list", arguments: null }], ["chrona_modules", { caller: { kind: "owner" } }],
    ["chrona_run_answer", { interactionId: "i1", decision: "other" }], ["chrona_chat", { text: ["hi"] }],
  ] as const) assert.equal((await tool(name, args)).isError, true, name);
  for (const args of [null, [], "x", 3]) assert.equal((await rpc("tools/call", { name: "chrona_modules", arguments: args })).body.error.code, -32602);
  assert.equal(forwarded().length, beforeInvalid, "invalid fixed arguments never reach routed calls");
  const decisions = calls.filter(([target]) => target === "approvals.resolve").length;
  assert.equal((await tool("chrona_module_call", { name: "approvals.resolve", arguments: { approval: "a1", decision: "approve" } })).isError, true);
  assert.equal((await tool("chrona_module_call", { name: "agent.write", arguments: { runId: "run-mcp", input: { kind: "answer", questionId: "i1", answer: { decision: "cancel" } } } })).isError, true);
  assert.equal(calls.filter(([target]) => target === "approvals.resolve").length, decisions);

  assert.equal((await json("chrona_module_tools", { query: "author" })).length, 8);
  const author = (name: string, input: Args) => json("chrona_module_call", { name: `author.${name}`, arguments: { input } });
  const prepared = await author("prepare", { requestKey: "material-one", submitter: { moduleId: "author-id", hash: "a".repeat(64) }, target: newTarget, goal: "Use supplied material", intent: { changes: ["Add example"] } });
  assert.equal(prepared.kind, "material-only"); assert.equal(prepared.execution.supported, false);
  assert.deepEqual(forwarded().at(-1)!.params.expectedTarget, { moduleId: "author-id", hash: "a".repeat(64) });
  const { requestKey: admissionKey, ...admissionArgs } = prepared.admission;
  assert.equal((await tool("chrona_module_call", { name: "modules.admit", arguments: admissionArgs, key: admissionKey })).isError, true);
  const admission = { admissionId: "fixed-admission" };
  await json("chrona_module_call", { name: "author.write", arguments: { path: "sources/workspace/index.ts", content: "material" } });
  assert.equal((await json("chrona_module_call", { name: "author.read", arguments: { path: "sources/workspace/index.ts" } })).content, "material");
  await json("chrona_module_call", { name: "author.list", arguments: { path: "sources/workspace" } });
  await author("stage", { name: "example", from: "sources/workspace", to: "packages/stage", provenance: { kind: "local", label: "owner supplied" } });
  await author("source", { admissionId: admission.admissionId, moduleId: "example-id", hash: "a".repeat(64), to: "sources/workspace" });
  const submission = { admissionId: admission.admissionId, requestKey: "material-one", item: { name: "example", dir: "packages/stage/source", intent: { changes: ["Add example"] } } };
  const refused = await tool("chrona_module_call", { name: "author.submit", arguments: { input: submission } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /requires user confirmation/);
  assert.ok(!calls.some(([target]) => target === "author.submit"));
  for (const name of ["notify.send", "qq.reply"]) {
    assert.deepEqual(await json("chrona_module_tools", { query: name }), []);
    assert.ok((await json("chrona_module_reference")).some((entry: Args) => entry.target === name));
    const blocked = await tool("chrona_module_call", { name });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /^not_found:/);
  }
  assert.equal((await author("receipt", { receiptId: "fixed-receipt" })).state, "submitted");
  assert.ok(!calls.some(([target]) => target === "agent.run"), "material tooling never claims automatic model authoring");
  const filters = [{ state: "open" }];
  assert.deepEqual(await json("chrona_module_call", { name: "planning.search", arguments: { filters } }), { filters });
  const planningCalls = calls.filter(([target]) => target === "planning.search").length;
  for (const args of [{ filters: [{ state: "wrong" }] }, { filters: [{ state: "open", scope: "always" }] }, { filters: "wrong" }, { filters, caller: "owner" }]) assert.equal((await tool("chrona_module_call", { name: "planning.search", arguments: args })).isError, true);
  assert.equal(calls.filter(([target]) => target === "planning.search").length, planningCalls);
  for (const name of ["modules.build-owner", "modules.install", "modules.source", "agent.private", "files.missing", "planning.searc"]) assert.equal((await tool("chrona_module_call", { name })).isError, true);
  contracts.push(contract("files.later", objectSchema(), "files"));
  assert.equal((await json("chrona_module_tools", { query: "files.later" }))[0].target, "files.later");
  const changed = contracts.find(tool => tool.target === "files.list")!;
  changed.description = "Updated documentation";
  assert.deepEqual(await json("chrona_module_call", { name: "files.list" }), ["file"]);
  assert.deepEqual(forwarded().at(-1)!.params.expectedTarget, { moduleId: "files-id", hash: "a".repeat(64) });
  delete changed.moduleId;
  assert.equal((await tool("chrona_module_call", { name: "files.list" })).isError, true, "application tools require an identity binding");
  changed.moduleId = "files-id";
  contracts.push(changed);
  assert.equal((await tool("chrona_module_call", { name: "files.list" })).isError, true, "ambiguous exact contracts cannot be forwarded");
  contracts.pop();
  contracts.splice(contracts.indexOf(changed), 1);
  assert.equal((await tool("chrona_module_call", { name: "files.list" })).isError, true, "removed tools cannot be called from stale discovery");

  assert.equal((await tool("chrona_module_call", { name: "planning.internal" })).isError, true, "generic calls require user-visible contracts");

  const reply = await json("chrona_chat", { text: "hi", key: "one", requestKey: "message-one" });
  assert.equal(reply.reply, "done"); assert.match(reply.sessionId, /^mcp-agent:/);
  const started = calls.find(([target]) => target === "agent.run")![1];
  assert.equal(started.lane, "foreground"); assert.equal(started.prompt, "hi");
  const starts = calls.filter(([target]) => target === "agent.run").length;
  assert.equal((await json("chrona_chat", { text: "hi", key: "one", requestKey: "message-one" })).runId, reply.runId);
  assert.equal(calls.filter(([target]) => target === "agent.run").length, starts);
  assert.equal((await tool("chrona_chat", { text: "changed", key: "one", requestKey: "message-one" })).isError, true);
  assert.equal((await json("chrona_sessions")).length, 1);
  assert.equal((await json("chrona_session", { sessionId: reply.sessionId })).id, reply.sessionId);
  assert.equal((await json("chrona_session_messages", { sessionId: reply.sessionId, limit: 1 })).items[0].text, "done");
  assert.equal((await json("chrona_session_transcript", { sessionId: reply.sessionId }))[0].text, "done");
  for (const sessionId of ["build-1", "qq-agent:foreign", "web-agent:foreign", "mcp-agent:absent"]) {
    for (const name of ["chrona_session", "chrona_session_messages", "chrona_session_transcript", "chrona_runs"]) assert.equal((await tool(name, { sessionId })).isError, true);
    assert.equal((await tool("chrona_chat", { sessionId, text: "hi" })).isError, true);
    assert.equal((await tool("chrona_session_update", { sessionId, title: "new" })).isError, true);
  }
  await json("chrona_run_answer", { interactionId: "i1", decision: "submit", value: "answer" });
  assert.deepEqual(calls.at(-1), ["agent.write", { runId: "run-mcp", input: { kind: "answer", questionId: "i1", answer: { decision: "submit", value: "answer" } } }]);
  await json("chrona_run_cancel", { runId: "run-mcp" });
  assert.deepEqual(calls.at(-1), ["agent.stop", { runId: "run-mcp" }]);
  assert.equal((await tool("chrona_run_cancel", { runId: "foreign-run" })).isError, true);
  assert.equal((await tool("chrona_run_answer", { interactionId: "foreign-question", decision: "cancel" })).isError, true);
  // [MCP-018] Replaying a request after another turn returns the original Run and reply.
  assert.equal((await json("chrona_chat", { text: "next", key: "one", requestKey: "message-two" })).reply, "later");
  const replay = await json("chrona_chat", { text: "hi", key: "one", requestKey: "message-one" });
  assert.equal(replay.runId, reply.runId);
  assert.equal(replay.reply, reply.reply);
  assert.equal(calls.filter(([target]) => target === "agent.run").length, starts + 1);
  await json("chrona_session_update", { sessionId: reply.sessionId, title: "Renamed" });
  assert.equal((await json("chrona_session", { sessionId: reply.sessionId })).title, "Renamed");
  assert.equal((await json("chrona_session_new", { key: "one" })).status, "ended");
  assert.equal((await json("chrona_sessions", { status: "ended" })).length, 1);
  assert.ok(!calls.some(([target]) => /^(history|chat|content|schedules)\./.test(target) || /build-|permissions|interfaces|settings-get|settings-set|catalog|install/.test(target)));
} finally { await module.stop(); }
