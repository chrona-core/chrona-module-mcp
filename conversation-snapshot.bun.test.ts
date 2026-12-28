import { readFile, writeFile } from "./journal-test-storage";
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentConversations } from "./agent-conversations";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const at = "2026-11-09T00:00:00.000Z";
function session(source: "web" | "mcp" | "qq", count = 137) {
  return {
    id: `${source}-agent:legacy`, source, key: "private-key", contextId: "private-context", title: "历史会话", status: "active",
    createdAt: at, lastActivityAt: at,
    messages: Array.from({ length: count }, (_, i) => ({ id: `message-${i}`, direction: "in" as const, text: `saved-${i}`, createdAt: at, attachments: [{ ref: `ref-${i}`, metadata: { title: "saved" } }] })),
    // An active turn without a final reply would trigger Agent refresh in messages()/execution().
    turns: [{ id: "turn", key: "request", text: "saved", at, runId: "run-legacy", status: "running", active: true, phase: "saved-phase", streamPending: true, baseline: [], transcript: [], interactions: [] }],
  };
}
async function fixture(create = createAgentConversations, source: "web" | "mcp" | "qq" = "web") {
  const dataDir = await mkdtemp(join(tmpdir(), "chrona-journal-snapshot-")); directories.push(dataDir);
  const directory = join(dataDir, "conversations"), path = join(directory, "sessions.sqlite");
  await mkdir(directory);
  const saved = session(source);
  await writeFile(path, JSON.stringify({ version: 1, sessions: [saved] }));
  // A fixed old mtime detects atomic saves even if the serialized bytes are unchanged.
  await utimes(path, new Date(at), new Date(at));
  const calls: unknown[] = [], replies: unknown[] = [];
  const app = create({ dataDir, source, call: async (...args) => { calls.push(args); throw new Error("offline: calls forbidden"); }, reply: event => { replies.push(event); }, deliveryPages: async () => { calls.push("deliveryPages"); throw new Error("offline: delivery forbidden"); } });
  const disk = async () => ({ bytes: await readFile(path, "utf8"), mtime: (await stat(path)).mtimeMs, ino: (await stat(path)).ino, files: await readdir(directory) });
  return { app, saved, path, disk, calls, replies };
}

for (const [label, create, source] of [
  ["web", createAgentConversations, "web"], ["mcp", createAgentConversations, "mcp"], ["qq", createAgentConversations, "qq"],
] as const) test(`${label}: snapshot is bounded persisted history with no calls, replies or file mutation`, async () => {
  const f = await fixture(create, source), before = await f.disk();
  const snapshot = await f.app.snapshot(f.saved.id);
  expect(snapshot.session).toEqual({ id: f.saved.id, source, title: "历史会话", status: "active", createdAt: at, lastActivityAt: at });
  expect(snapshot.messages).toEqual(f.saved.messages.slice(-100));
  expect(snapshot.messages).toHaveLength(100);
  expect(snapshot.messages[0]?.id).toBe("message-37");
  expect(snapshot.execution).toMatchObject({ runId: "run-legacy", status: "running", active: true, phase: "saved-phase", canContinue: false, replyPending: false });
  expect(await f.app.list()).toHaveLength(1);
  expect(f.calls).toEqual([]);
  expect(f.replies).toEqual([]);
  expect(await f.disk()).toEqual(before);
});

test("snapshot and list reads are detached, including nested attachments and session metadata", async () => {
  const f = await fixture(), before = await f.disk();
  const first = await f.app.snapshot(f.saved.id), original = structuredClone(first);
  first.session.title = "changed";
  first.messages[0]!.text = "changed";
  (first.messages[0]!.attachments[0] as { metadata: { title: string } }).metadata.title = "changed";
  first.messages.pop();
  first.execution!.status = "changed";
  const listed = await f.app.list();
  listed[0]!.title = "changed";
  listed.pop();
  expect(await f.app.snapshot(f.saved.id)).toEqual(original);
  expect((await f.app.snapshot(f.saved.id)).execution?.status).toBe("running");
  expect((await f.app.list())[0]?.title).toBe("历史会话");
  expect(await f.disk()).toEqual(before);
});

test("updating one session leaves other session rows untouched", async () => {
  const f = await fixture(), other = { ...session("web"), id: "web-agent:other" };
  await writeFile(f.path, JSON.stringify({ version: 1, sessions: [f.saved, other] }));
  const db = new Database(f.path);
  try {
    db.exec("CREATE TABLE writes(id TEXT); CREATE TRIGGER observe_session_update AFTER UPDATE ON conversations BEGIN INSERT INTO writes VALUES(new.id); END");
    await f.app.update(f.saved.id, { title: "Changed session" });
    expect(db.query("SELECT id FROM writes").all()).toEqual([{ id: f.saved.id }]);
    expect(JSON.parse((db.query("SELECT data FROM conversations WHERE id=?").get(other.id) as { data: string }).data)).toEqual(other);
  } finally { db.close(); }
});

test("[SDK-071] saving a MCP conversation preserves its admitted attachment references", async () => {
  const f = await fixture(createAgentConversations, "mcp");
  const content = [f.saved.messages[0]!.attachments[0]!.ref];
  const turn = { ...f.saved.turns[0]!, attachments: content, runRequest: { prompt: "saved", tools: [], attachments: content } };
  await writeFile(f.path, JSON.stringify({ version: 1, sessions: [{ ...f.saved, turns: [turn] }] }));
  const before = await f.disk();
  expect((await f.app.snapshot(f.saved.id)).execution?.runId).toBe(turn.runId);
  expect(await f.disk()).toEqual(before);
  await f.app.update(f.saved.id, { title: "Renamed conversation" });
  const saved = JSON.parse((await f.disk()).bytes).sessions[0];
  expect(saved.messages[0].attachments).toEqual(f.saved.messages[0]!.attachments);
  expect(saved.turns[0].attachments).toEqual(content);
  expect(saved.turns[0].runRequest).toEqual({ prompt: "saved", tools: [], attachments: content });
  expect(saved.turns[0]).not.toHaveProperty("content");
});

test("missing, invalid and other-entry identities return not_found without effects", async () => {
  const f = await fixture();
  const foreign = session("qq");
  const wrongSource = { ...session("mcp"), id: "web-agent:wrong-source" };
  await writeFile(f.path, JSON.stringify({ version: 1, sessions: [f.saved, foreign, wrongSource] }));
  const before = await f.disk();
  for (const id of ["", "invalid", "web-agent:missing", foreign.id, wrongSource.id, null as unknown as string]) {
    await expect(f.app.snapshot(id)).rejects.toMatchObject({ code: "not_found" });
  }
  expect(f.calls).toEqual([]);
  expect(f.replies).toEqual([]);
  expect(await f.disk()).toEqual(before);
});

test("empty history has no execution; an unadmitted turn stays historical without admission", async () => {
  const f = await fixture();
  f.saved.messages = []; f.saved.turns = [];
  await writeFile(f.path, JSON.stringify({ version: 1, sessions: [f.saved] }));
  expect(await f.app.snapshot(f.saved.id)).toMatchObject({ messages: [], execution: null });
  const pending = { ...session("web", 1), turns: [{ ...session("web").turns[0]!, runId: undefined, status: "pending" }] };
  await writeFile(f.path, JSON.stringify({ version: 1, sessions: [pending] }));
  const before = await f.disk();
  expect(await f.app.snapshot(f.saved.id)).toMatchObject({ messages: pending.messages, execution: null });
  expect(f.calls).toEqual([]);
  expect(f.replies).toEqual([]);
  expect(await f.disk()).toEqual(before);
});

test("history cursor reaches every older message and rejects foreign cursors", async () => {
  const f = await fixture(createAgentConversations, "web");
  const first = await f.app.snapshot(f.saved.id, { limit: 100 });
  expect(first.nextCursor).toBe("message-37");
  const older = await f.app.snapshot(f.saved.id, { cursor: first.nextCursor!, limit: 100 });
  expect(older.messages.map(message => message.id)).toEqual(f.saved.messages.slice(0, 37).map(message => message.id));
  expect(older.nextCursor).toBeNull();
  await expect(f.app.snapshot(f.saved.id, { cursor: "foreign" })).rejects.toMatchObject({ code: "invalid" });
});

test("[MCP-009] [MCP-018] a supplemental request in an older conversation cannot shadow another key's replay", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "chrona-mcp-replay-")); directories.push(dataDir);
  const effects: string[] = [];
  const restart = () => createAgentConversations({ dataDir, source: "mcp", tools: [], reply: () => {}, call: async (target, args = {}) => {
    if (target === "agent.read") return { run: { runId: args.runId, status: "running", active: true }, items: [], interactions: [], nextCursor: null };
    effects.push(target);
    if (target === "agent.run") return { runId: `run-${effects.length}`, contextId: `context-${effects.length}`, status: "running", active: true };
    if (target === "agent.write") return { accepted: true };
    throw new Error(`Unexpected call: ${target}`);
  } });
  const app = restart(), message = { text: "same", requestKey: "x" };
  const a = await app.send({ key: "A", text: "first", requestKey: "first" });
  const b = await app.send({ key: "B", ...message });
  const supplement = await app.send({ session: a.sessionId, ...message });
  expect(supplement.runId).toBe(a.runId);
  expect(await restart().send({ key: "B", ...message })).toEqual(b);
  expect(await restart().send({ key: "A", ...message })).toEqual(supplement);
  await expect(app.send({ key: "B", requestKey: "x", text: "changed" })).rejects.toMatchObject({ code: "conflict" });
  const c = await app.send({ key: "C", ...message });
  expect([a.sessionId, b.sessionId]).not.toContain(c.sessionId);
  expect(effects).toEqual(["agent.run", "agent.run", "agent.write", "agent.run"]);
});

test("[MCP-009] [MCP-010] discovery failure, refused commands and lost receipts survive restart without redispatch", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "mcp-admission-")); directories.push(dataDir);
  const commands: string[] = [], checks: string[] = [];
  let mode = "discovery", recovered = false;
  const run = { runId: "run-original", contextId: "context", active: true, status: "running" };
  const restart = () => createAgentConversations({ dataDir, source: "mcp", reply: () => {},
    callStatus: async ({ target, key }) => {
      checks.push(key);
      return recovered ? { status: "succeeded", output: target === "agent.run" ? run : { accepted: true } } : { status: "unknown" };
    },
    call: async (target, args, options) => {
      if (target === "modules.list") { if (mode === "discovery") throw Error("discovery unavailable"); return { items: [] }; }
      if (target === "modules.tools") return { items: Array.from({ length: 101 }, (_, i) => ({ target: `example.tool${i}` })) };
      if (target === "agent.read") return { run, items: [], interactions: [], nextCursor: null };
      if (target === "agent.recover") throw Error("offline");
      commands.push(options!.key!);
      if (target === "agent.run") expect(args!.tools).toHaveLength(101);
      throw Object.assign(Error(mode), { code: mode });
    } });
  const first = { key: "thread", requestKey: "first", text: "first" };
  await expect(restart().send(first)).rejects.toThrow("discovery unavailable");
  expect(await restart().list()).toHaveLength(0);
  for (const requestKey of ["first", "follow"]) {
    mode = "invalid";
    const refused = { ...first, requestKey };
    await expect(restart().send(refused)).rejects.toMatchObject({ code: "invalid" });
    await expect(restart().send(refused)).rejects.toMatchObject({ code: "invalid" });
    mode = "unknown"; recovered = false;
    const lost = { ...first, requestKey: `${requestKey}-lost` };
    await expect(restart().send(lost)).rejects.toMatchObject({ code: "unknown" });
    await expect(restart().send(lost)).rejects.toMatchObject({ code: "unknown" });
    expect(await restart().poll()).toBe(true);
    expect(checks.at(-1)).toBe(commands.at(-1));
    recovered = true;
    expect((await restart().send(lost)).runId).toBe(run.runId);
  }
  expect(commands.map(key => key.split(":")[0])).toEqual(["mcp-run", "mcp-run", "mcp-write", "mcp-write"]);
  const [thread] = await restart().list();
  expect((await restart().snapshot(thread!.id)).messages.map(m => m.delivery)).toEqual(["rejected", "accepted", "rejected", "accepted"]);
});

test("[MCP-010] original receipt confirms non-admission or write refusal without replay", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "mcp-refused-")); directories.push(dataDir);
  const commands: string[] = [];
  const run = { runId: "r", contextId: "ctx", active: true, status: "running" };
  const app = createAgentConversations({ dataDir, source: "mcp", tools: [], reply() {},
    callStatus: async ({ target }) => ({ status: target === "agent.write" ? "failed" : "unknown" }),
    call: async target => {
      if (target === "agent.recover") return { state: "unadmitted" };
      if (target === "agent.read") return { run, items: [], interactions: [], nextCursor: null };
      commands.push(target);
      if (commands.length === 2) return run;
      throw Error("lost");
    } });
  for (const requestKey of ["initial", "follow"]) {
    const input = { key: "thread", text: "hello", requestKey };
    await expect(app.send(input)).rejects.toMatchObject({ code: "unknown" });
    await expect(app.send(input)).rejects.toMatchObject({ code: "failed" });
    if (requestKey === "initial") expect((await app.send({ ...input, requestKey: "next" })).runId).toBe("r");
  }
  expect(commands).toEqual(["agent.run", "agent.run", "agent.write"]);
});

test("[MCP-010] a lost admission waits for original effects, then exposes stopped history without restarting", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "mcp-stopped-")); directories.push(dataDir);
  let effectsPending = true, starts = 0, original = "";
  const restart = () => createAgentConversations({ dataDir, source: "mcp", tools: [], reply() {},
    callStatus: async () => { throw Object.assign(Error("another version"), { code: "forbidden" }); },
    call: async (target, args, options) => {
      if (target === "agent.run") {
        if (++starts === 1) { original = options!.key!; throw Error("lost"); }
        return { contextId: "ctx", runId: "new", status: "queued", active: true };
      }
      if (target === "agent.recover" && args?.requestKey === original) return { state: "stopped", contextId: "ctx", runId: "old", effectsPending };
      if (target === "agent.read") return { run: { runId: "old", status: "finished", active: false }, items: [], interactions: [], transcript: [], nextCursor: null };
      throw Error("unexpected call");
    } });
  const first = { key: "thread", requestKey: "old", text: "hello" };
  await expect(restart().send(first)).rejects.toMatchObject({ code: "unknown" });
  await expect(restart().send(first)).rejects.toMatchObject({ code: "unknown" });
  await expect(restart().send({ ...first, requestKey: "next" })).rejects.toMatchObject({ code: "conflict" });
  effectsPending = false;
  expect((await restart().send(first)).runId).toBe("old");
  expect((await restart().send({ ...first, requestKey: "next" })).runId).toBe("new");
  expect(starts).toBe(2);
});

test("[MCP-012] old preflight rows do not block admission; long prompts and all runs remain accessible", async () => {
  const f = await fixture(createAgentConversations, "mcp");
  const turns = Array.from({ length: 11 }, (_, i) => ({ ...f.saved.turns[0]!, id: `t${i}`, runId: `r${i}`, active: false, status: "finished" }));
  await writeFile(f.path, JSON.stringify({ sessions: [{ ...f.saved, turns: [...turns, { ...f.saved.turns[0]!, runId: undefined, status: "pending" }] }] }));
  const text = "😀".repeat(20001);
  const app = createAgentConversations({ dataDir: join(f.path, "../.."), source: "mcp", tools: [], reply: () => {}, call: async (target, args) => {
    expect(target).toBe("agent.run"); expect(args?.prompt).toBe(text);
    return { runId: "new", contextId: "context", active: true, status: "queued" };
  } });
  await app.send({ session: f.saved.id, requestKey: "new", text });
  expect((await app.runs(f.saved.id)).map(run => run.id)).toEqual([...turns.map(t => t.runId), "new"]);
});

test("[MCP-017] mixed journals exclude foreign conversations from reads, writes and background refresh", async () => {
  const f = await fixture(createAgentConversations, "mcp");
  const foreign = session("web");
  const wrongSource = { ...session("qq"), id: "mcp-agent:foreign" };
  await writeFile(f.path, JSON.stringify({ sessions: [foreign, wrongSource, f.saved] }));
  const db = new Database(f.path);
  try { db.query("UPDATE conversations SET id=? WHERE id=?").run("mcp-agent:wrong-row", f.saved.id); }
  finally { db.close(); }
  const before = await f.disk();
  expect(await f.app.list()).toEqual([]);
  expect(await f.app.runs()).toEqual([]);
  expect(await f.app.poll()).toBe(false);
  for (const { id } of [foreign, wrongSource]) {
    await expect(f.app.session(id)).rejects.toMatchObject({ code: "not_found" });
    await expect(f.app.update(id, { title: "Not ours" })).rejects.toMatchObject({ code: "not_found" });
  }
  await expect(f.app.interrupt("run-legacy")).rejects.toMatchObject({ code: "not_found" });
  expect(f.calls).toEqual([]);
  expect(await f.disk()).toEqual(before);
});
