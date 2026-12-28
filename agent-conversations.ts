import { readItems } from "chrona";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { redactSensitiveText } from "./redaction";
import { captureApplicationDelivery, createDeliveryReconciler, reconcileApplicationDelivery, validApplicationDelivery, type ApplicationDelivery, type DeliveryPages } from "./delivery";

type Target = string | { moduleId: string; tool: string };
type Args = Record<string, unknown>;
type Call = (target: string, args?: Args, options?: { key?: string }) => Promise<unknown>;
type Transcript = { at: string; kind: string; text?: string; tool?: string; error?: boolean }[];
type Execution = { runId: string; status: string; active: boolean; phase?: string; reason?: string; canContinue: boolean; replyPending?: boolean; pendingAdmission?: { requestKey: string }; pendingContinuation?: { runId: string; requestKey: string }; applicationDelivery?: ApplicationDelivery[] };
type Message = { id: string; direction: "in" | "out"; text: string; createdAt: string; attachments: unknown[]; externalId?: string; inReplyTo?: string; input?: string; requestKey?: string; runId?: string; delivery?: "pending" | "accepted" | "rejected" | "unknown"; failureCode?: string; execution?: Execution; progress?: string };
type RunRequest = { prompt: string; tools: Target[]; attachments: string[] };
type Turn = { pendingToolResults?: string[]; applicationDelivery?: ApplicationDelivery[]; deliveryCheckedAt?: string; id: string; key: string; text: string; prompt?: string; input?: string; attachments?: string[]; at: string; runId?: string; status: string; active: boolean; phase?: string; reason?: string; cursor?: string; eventCursor?: string; streamPending?: boolean; continuationOf?: string; runRequest?: RunRequest; baseline: Transcript; transcript: Transcript; interactions: { id: string; status: string }[] };
type Conversation = { id: string; contextId?: string; key: string; title: string; status: "active" | "ended"; source: "web" | "mcp" | "qq"; createdAt: string; lastActivityAt: string; messages: Message[]; turns: Turn[] };
type State = { sessions: Conversation[] };
type Options = { dataDir: string; call: Call; callStatus?: (selector: { target: "agent.run" | "agent.write"; key: string }) => Promise<{ status: string; output?: unknown }>; reply: (event: Args) => void; now?: () => Date; source?: "web" | "mcp" | "qq"; tools?: Target[]; deliveryPages?: DeliveryPages };
type Runtime = Options & { now: () => Date; source: "web" | "mcp" | "qq"; background?: boolean; checkDelivery?: ReturnType<typeof createDeliveryReconciler> };
const deliveryOperation = (options: Runtime): Runtime => ({ ...options, checkDelivery: createDeliveryReconciler(options.call, options.deliveryPages) });
type SendInput = { session?: string; key?: string; text: unknown; requestKey?: string; attachments?: unknown[]; quotedExternalId?: string };
type TextInput = SendInput & { text: string };
type SendRequest = { input: TextInput; key: string; identity: string };
type PromptedSend = SendRequest & { prompt: string };
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

function isRunRequest(input: unknown): input is RunRequest {
  if (!input || typeof input !== "object") return false;
  const value = input as Record<string, unknown>;
  return typeof value.prompt === "string"
    && Array.isArray(value.tools) && value.tools.every(tool => typeof tool === "string" || !!tool && typeof tool === "object" && typeof (tool as { moduleId?: unknown }).moduleId === "string" && typeof (tool as { tool?: unknown }).tool === "string")
    && Array.isArray(value.attachments) && value.attachments.every(ref => typeof ref === "string");
}
function journalDatabase(dataDir: string) {
  const directory = join(dataDir, "conversations"), path = join(directory, "sessions.sqlite");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))");
  return db;
}
type Selection = { key?: string; requestKey?: string; runId?: string; questionId?: string; summaries?: boolean };
async function load({ dataDir, source }: Runtime, id?: string, selection: Selection = {}): Promise<State> {
  const path = join(dataDir, "conversations", "sessions.sqlite");
  if (!existsSync(path)) {
    if (existsSync(join(dataDir, "conversations", "state.json"))) throw failure("conflict", "Unsupported conversation storage format");
    return { sessions: [] };
  }
  const db = new Database(path, { readonly: true, strict: true });
  let rows: { id: string; data: string }[];
  try {
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
    if (version !== 0) throw failure("conflict", `Unsupported conversation storage version ${version}`);
    const clauses: string[] = [], values: string[] = [];
    if (id !== undefined) { clauses.push("id=?"); values.push(id); }
    if (selection.requestKey !== undefined) {
      const matches = [
        "EXISTS(SELECT 1 FROM json_each(data,'$.turns') WHERE json_extract(value,'$.key')=?)",
        "EXISTS(SELECT 1 FROM json_each(data,'$.messages') WHERE json_extract(value,'$.requestKey')=?)",
      ];
      if (selection.key !== undefined) {
        clauses.push("json_extract(data,'$.key')=?");
        values.push(selection.key);
        matches.push("json_extract(data,'$.status')='active'");
      }
      clauses.push(`(${matches.join(" OR ")})`);
      values.push(selection.requestKey, selection.requestKey);
    }
    if (selection.runId !== undefined) {
      clauses.push("EXISTS(SELECT 1 FROM json_each(data,'$.turns') WHERE json_extract(value,'$.runId')=?)");
      values.push(selection.runId);
    }
    if (selection.questionId !== undefined) {
      clauses.push("EXISTS(SELECT 1 FROM json_each(data,'$.turns') t, json_each(t.value,'$.interactions') q WHERE json_extract(q.value,'$.id')=?)"); values.push(selection.questionId);
    }
    const projected = "CASE WHEN ? THEN json_remove(data,'$.messages','$.turns') ELSE data END";
    const where = clauses.length ? ` AND ${clauses.join(" AND ")}` : "";
    rows = db.query<{ id: string; data: string }, (number | string)[]>(`SELECT id, ${projected} AS data FROM conversations
      WHERE id GLOB ? AND json_extract(data,'$.source')=? AND json_extract(data,'$.id')=id${where} ORDER BY rowid`)
      .all(Number(!!selection.summaries), `${source}-agent:*`, source, ...values);
  }
  finally { db.close(); }
  const state = { sessions: rows.map(row => JSON.parse(row.data)) } as { sessions: (Conversation | null)[] };
  if (state.sessions.some(s => !validSession(s, !!selection.summaries))) throw failure("conflict", "Web conversation journal is invalid");
  return state as State;
}
function validSession(session: Conversation | null, summary: boolean) {
  if (!session) return false;
  if (!summary && (!Array.isArray(session.messages) || !Array.isArray(session.turns))) return false;
  if (summary) return true;
  return session.turns.every(validTurn);
}
function validTurn(turn: Turn) {
  return !Object.hasOwn(turn, "content") && (!turn.runRequest || !Object.hasOwn(turn.runRequest, "content"))
    && (turn.pendingToolResults === undefined || (Array.isArray(turn.pendingToolResults)
      && turn.pendingToolResults.every(id => typeof id === "string" && !!id && id.length <= 128)))
    && (turn.runRequest === undefined || isRunRequest(turn.runRequest))
    && (turn.applicationDelivery === undefined || validApplicationDelivery(turn.applicationDelivery))
    && (turn.deliveryCheckedAt === undefined || Number.isFinite(Date.parse(turn.deliveryCheckedAt)));
}
async function save(dataDir: string, state: State) {
  const db = journalDatabase(dataDir);
  try {
    db.transaction(() => {
      const upsert = db.query("INSERT INTO conversations(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data<>excluded.data");
      for (const session of state.sessions) upsert.run(session.id, JSON.stringify(session));
    }).immediate();
  } finally { db.close(); }
}

function owned(state: State, id: string) {
  const session = state.sessions.find(s => s.id === id);
  if (!session) throw failure("not_found", "MCP conversation not found");
  return session;
}
const result = (session: Conversation, turn: Turn, message: Message) => ({ sessionId: session.id, messageId: message.id, runId: turn.runId ?? null, queued: turn.status === "queued" });
async function conversationTools({ tools, call }: Runtime) {
  if (tools) return [...new Set(tools)];
  const apps = await readItems<{ id: string; name: string }>(call, "modules.list", { limit: 100 });
  const excluded = new Set(apps.filter(app => ["agent", "web", "qq", "mcp"].includes(app.name)).map(app => app.id));
  const available = await readItems<{ target: Target; moduleId?: string }>(call, "modules.tools", { audience: "user", limit: 100 });
  const selected: Target[] = [], seen = new Set<string>();
  for (const item of available) {
    const target = typeof item.target === "string" && item.moduleId ? { moduleId: item.moduleId, tool: item.target.slice(item.target.indexOf(".") + 1) } : item.target;
    const identity = JSON.stringify(target);
    if ((typeof target === "string" ? !target.startsWith("agent.") : !excluded.has(target.moduleId)) && !seen.has(identity)) { selected.push(target); seen.add(identity); }
  }
  return selected;
}
const refusals = new Set(["invalid", "forbidden", "conflict", "not_found", "cycle"]);
function command(options: Runtime, message: Message) {
  const write = message.requestKey !== undefined;
  return { target: write ? "agent.write" as const : "agent.run" as const, key: `${options.source}-${write ? "write" : "run"}:${message.id}` };
}
function settle(session: Conversation, message: Message, turn: Turn | undefined, output: unknown, code?: string) {
  const result = output as { accepted?: unknown; contextId?: unknown; runId?: unknown; status?: unknown; active?: unknown } | null;
  if (turn && typeof result?.runId === "string" && result.runId && typeof result.contextId === "string" && result.contextId && typeof result.status === "string" && typeof result.active === "boolean") {
    session.contextId = result.contextId;
    turn.runId = result.runId;
    applyRunView(turn, { runId: result.runId, status: result.status, active: result.active });
    message.delivery = "accepted";
  } else if (!turn && result?.accepted === true) message.delivery = "accepted";
  else {
    message.delivery = code ? "rejected" : "unknown";
    if (message.delivery === "rejected") message.failureCode = code;
    if (turn) { turn.status = message.delivery; turn.active = message.delivery === "unknown"; }
  }
}
async function submit(options: Runtime, state: State, session: Conversation, message: Message, args: Args, turn?: Turn) {
  const { target, key } = command(options, message);
  message.delivery = "pending";
  await save(options.dataDir, state);
  let output: unknown;
  try { output = await options.call(target, args, { key }); }
  catch (error) {
    const code = (error as { code?: string } | null)?.code;
    settle(session, message, turn, undefined, code && refusals.has(code) ? code : undefined);
    await save(options.dataDir, state);
    if (!message.failureCode) throw failure("unknown", error instanceof Error ? error.message : "Agent receipt unavailable");
    throw error;
  }
  settle(session, message, turn, output);
  await save(options.dataDir, state);
  requireAccepted(message);
}
// A frozen command may already have crossed the boundary. Never invoke it again.
async function reconcileCommand(options: Runtime, state: State, session: Conversation, message: Message, turn?: Turn) {
  if (message.delivery === "accepted" || message.delivery === "rejected") return;
  const selector = command(options, message);
  if (turn && !turn.runRequest) {
    // Legacy preflight failed before the first possible dispatch.
    settle(session, message, turn, undefined, "failed");
  } else {
    const receipt = await options.callStatus?.(selector).catch(() => undefined);
    if (receipt?.status === "succeeded" && receipt.output != null) settle(session, message, turn, receipt.output);
    else if (receipt?.status === "failed") settle(session, message, turn, undefined, "failed");
    else if (turn && (!receipt || receipt.status === "unknown" || receipt.status === "succeeded")) {
      const proof = await options.call("agent.recover", { requestKey: selector.key }).catch(() => null) as { state: string; runId?: string; contextId?: string; effectsPending?: boolean } | null;
      if (proof?.state === "current" || (proof?.state === "stopped" && proof.effectsPending === false)) {
        // Recovery identifies the original Run, not its result. Read the Run before continuing.
        settle(session, message, turn, { ...proof, status: "unknown", active: true });
      } else if (proof?.state === "unadmitted") settle(session, message, turn, undefined, "failed");
      else return;
    } else return;
  }
  await save(options.dataDir, state);
}
function requireAccepted(message: Message) {
  if (message.delivery === "rejected") throw failure(message.failureCode ?? "failed", "原消息未受理，请使用新请求键发送。");
  if (message.delivery !== "accepted") throw failure("unknown", "消息是否受理尚未确认，请用原请求键核对。");
}
const resumable = new Set(["failed", "timed_out", "provider_unavailable", "cancelled"]);
function execution(turn: Turn): Execution | null {
  return turn.runId ? { runId: turn.runId, status: turn.status, active: turn.active, phase: turn.phase, reason: turn.reason, canContinue: !turn.active && resumable.has(turn.status), replyPending: !turn.active && !!turn.streamPending, ...(turn.applicationDelivery?.length ? { applicationDelivery: turn.applicationDelivery } : {}) } : null;
}
function terminalReason(status: string) {
  if (["finished", "queued", "running", "pending"].includes(status)) return undefined;
  if (status === "cancelled") return "处理已停止，已完成的操作会保留。";
  if (status === "timed_out") return "本次处理超时，尚未完成。";
  if (status === "provider_unavailable") return "执行服务不可用，本次处理未完成。";
  if (status === "unknown") return "执行是否停止尚未确认，请等待状态更新。";
  // The public Run view does not expose its stored internal error.
  return "本次执行失败，处理未完成；执行接口未提供详细原因。";
}
type AgentReadPage = { run: { runId: string; status: string; active: boolean }; transcript?: Transcript; interactions: Turn["interactions"]; items: { sequence: number; payload: unknown }[]; nextCursor: string | null; ended: boolean };
function applyRunView(turn: Turn, run: AgentReadPage["run"]) {
  if (run.runId !== turn.runId) throw failure("conflict", "Agent read returned another Run");
  turn.status = run.status; turn.active = run.active || ["queued", "running", "unknown"].includes(run.status);
  turn.reason = terminalReason(run.status);
}
function applyTranscript(turn: Turn, page: AgentReadPage, before?: string) {
  // Provider transcripts may span successive Runs. Preserve the next turn's boundary.
  if (page.transcript) turn.transcript = before === undefined ? page.transcript : page.transcript.filter(item => Date.parse(item.at) < Date.parse(before));
}
function applyReadPage(turn: Turn, page: AgentReadPage, before?: string) {
  applyRunView(turn, page.run);
  for (const item of page.items) {
    const payload = item.payload as { type?: string; value?: { phase?: unknown } } | null;
    if (payload?.type === "progress" && typeof payload.value?.phase === "string") turn.phase = payload.value.phase;
  }
  applyTranscript(turn, page, before);
  turn.interactions = page.interactions;
  captureApplicationDelivery(turn, page.items);
}
async function readTranscript(call: Call, turn: Turn, before?: string, eventView = false) {
  try {
    const cursorKey = eventView ? "eventCursor" : "cursor";
    let page: AgentReadPage;
    let more: boolean;
    do {
      const cursor = turn[cursorKey];
      page = await call("agent.read", { runId: turn.runId, ...(eventView && { view: "events" }), ...(cursor && { cursor }), limit: 100 }) as AgentReadPage;
      applyReadPage(turn, page, before);
      more = page.items.length === 100 && !!page.nextCursor && page.nextCursor !== cursor;
      if (page.nextCursor) turn[cursorKey] = page.nextCursor;
    } while (more);
    if (eventView) {
      if (turn.active) return false;
      // The normalized read supplies only the final transcript. Keep the event cursor and delivery facts.
      page = await call("agent.read", { runId: turn.runId, limit: 100 }) as AgentReadPage;
      applyRunView(turn, page.run);
      applyTranscript(turn, page, before);
    }
    return page.transcript !== undefined;
  } catch {
    // Normalized reads can fail while fetching the Provider transcript, hiding the durable Run view.
    // Native reads bypass that fetch. Consume only their Run view; never mix cursors or event streams.
    try {
      const page = await call("agent.read", { runId: turn.runId, view: "native", limit: 1 }) as AgentReadPage;
      applyRunView(turn, page.run);
    } catch (error) {
      // Losing read access (e.g. across versions) does not confirm that an active Run stopped.
      if (turn.active && ["not_found", "forbidden"].includes((error as { code?: string } | null)?.code ?? "")) {
        turn.status = "unknown"; turn.reason = terminalReason(turn.status);
      }
    }
    return false;
  }
}
function terminalReply(now: Runtime["now"], turn: Turn, previous?: Message): Message {
  const baseline = new Set(turn.baseline.map(item => JSON.stringify(item)));
  const progress = turn.transcript.filter(item => item.kind === "text" && !baseline.has(JSON.stringify(item))).map(item => item.text ?? "").join("\n\n").trim();
  const text = turn.status === "finished" ? progress || "处理已结束，没有新的文字回复。"
    : `${turn.reason}${progress ? `\n\n已产生的过程文字（不代表完成）：\n${progress}` : ""}`;
  return { ...previous, id: `reply:${turn.id}`, direction: "out", text, inReplyTo: turn.key, createdAt: previous?.createdAt ?? now().toISOString(), attachments: [], execution: execution(turn)!, ...(turn.status !== "finished" ? { progress } : {}) };
}
async function refresh(options: Runtime, state: State, session: Conversation, turn: Turn) {
  const { call, now, reply } = options;
  if (!turn.runId && turn.active && !turn.continuationOf) {
    const message = session.messages.find(item => item.id === turn.id);
    if (message) await reconcileCommand(options, state, session, message, turn);
    else if (!turn.runRequest) { turn.status = "rejected"; turn.active = false; await save(options.dataDir, state); }
  }
  if (!turn.runId) return;
  const previousTurn = JSON.stringify(turn);
  turn.streamPending = !await readTranscript(call, turn, session.turns[session.turns.indexOf(turn) + 1]?.at, options.source === "mcp");
  // A finished Run is not evidence that its final reply has been retrieved.
  if (turn.active || (turn.status === "finished" && turn.streamPending)) {
    if (previousTurn !== JSON.stringify(turn)) await save(options.dataDir, state);
    return;
  }
  await reconcileDelivery(options, state, session, turn, false);
  const previous = session.messages.find(message => message.id === `reply:${turn.id}`);
  const message = terminalReply(now, turn, previous);
  if (previous && JSON.stringify(previous) === JSON.stringify(message)) { await save(options.dataDir, state); return; }
  if (previous) Object.assign(previous, message); else session.messages.push(message);
  session.lastActivityAt = message.createdAt;
  // Persist before SSE, including corrections of old plain replies.
  await save(options.dataDir, state);
  reply({ session: session.id, message: message.id, text: message.text, execution: message.execution, progress: message.progress, "in-reply-to": turn.key, attachments: "[]" });
}
async function reconcileDelivery(options: Runtime, state: State, session: Conversation, turn: Turn, publish = true) {
  if (turn.active || !turn.applicationDelivery?.length) return;
  if (options.background && !needsBackgroundDelivery(options, turn)) return;
  const at = options.now().toISOString();
  // The actual receipt and immutable targets must survive a crash before any read checks.
  await save(options.dataDir, state);
  if (options.checkDelivery) await options.checkDelivery(turn.applicationDelivery, at);
  else await reconcileApplicationDelivery(options.call, turn.applicationDelivery, at, options.deliveryPages);
  turn.deliveryCheckedAt = at;
  const previous = session.messages.find(message => message.id === `reply:${turn.id}`);
  if (publish && previous) {
    const message = terminalReply(options.now, turn, previous);
    const changed = JSON.stringify(previous) !== JSON.stringify(message);
    Object.assign(previous, message);
    await save(options.dataDir, state);
    if (changed) options.reply({ session: session.id, message: message.id, text: message.text, execution: message.execution, progress: message.progress, "in-reply-to": turn.key, attachments: "[]" });
  } else await save(options.dataDir, state);
}
function needsRefresh(session: Conversation, turn: Turn) {
  return turn.runId && (turn.active || turn.streamPending || turn.pendingToolResults?.length || !session.messages.find(message => message.id === `reply:${turn.id}`)?.execution);
}
function hasPendingDelivery(turn: Turn) {
  return turn.applicationDelivery?.some(delivery => delivery.receiptCheck !== "current" || !["approved", "rejected"].includes(delivery.receipt.state));
}
function needsBackgroundDelivery(options: Runtime, turn: Turn) {
  // Follow unresolved receipts until approval/rejection. Historical activation/page
  // evidence is refreshed on explicit execution/messages reads, without a TTL.
  return hasPendingDelivery(turn) && (!turn.deliveryCheckedAt || options.now().getTime() - Date.parse(turn.deliveryCheckedAt) >= 1500);
}
async function refreshSession(options: Runtime, state: State, session: Conversation) {
  for (const message of session.messages) {
    if (message.requestKey && ["pending", "unknown"].includes(message.delivery ?? "")) await reconcileCommand(options, state, session, message);
  }
  for (const turn of session.turns) {
    if (turn.active || needsRefresh(session, turn)) await refresh(options, state, session, turn);
    else await reconcileDelivery(options, state, session, turn);
  }
}
function validateText(input: SendInput): asserts input is TextInput {
  if (typeof input.text !== "string" || !input.text.trim()) throw failure("invalid", "Message must not be blank");
}
function sendIdentity(input: TextInput, key: string) {
  if (!key || key.length > 200 || (input.key?.length ?? 0) > 200) throw failure("invalid", "Invalid message identity or attachments");
  return JSON.stringify([input.text, input.attachments ?? [], input.quotedExternalId ?? null]);
}
function findConversation(state: State, input: TextInput, key: string) {
  if (input.session) return owned(state, input.session);
  const prior = state.sessions.find(s => s.turns.some(turn => turn.key === key) || s.messages.some(message => message.requestKey === key));
  return prior ?? (input.key ? state.sessions.find(s => s.status === "active") : undefined);
}
function assertSendIdentity(previous: { text: string; input?: string }, { input, identity }: SendRequest) {
  if (previous.text !== input.text || (previous.input !== undefined && previous.input !== identity)) throw failure("conflict", "Web message request identity changed");
}
async function replaySend(options: Runtime, state: State, session: Conversation, request: SendRequest) {
  const { key } = request;
  const supplemental = session.messages.find(message => message.requestKey === key);
  if (supplemental) {
    assertSendIdentity(supplemental, request);
    await reconcileCommand(options, state, session, supplemental);
    requireAccepted(supplemental);
    return { sessionId: session.id, messageId: supplemental.id, runId: supplemental.runId ?? null, queued: false };
  }
  const prior = session.turns.find(turn => turn.key === key);
  if (prior) {
    if (prior.continuationOf) throw failure("conflict", "Web message request identity changed");
    assertSendIdentity(prior, request);
    const message = session.messages.find(m => m.id === prior.id)!;
    if (!prior.runId) {
      await reconcileCommand(options, state, session, message, prior);
      requireAccepted(message);
    }
    return result(session, prior, message);
  }
}
function newConversation(options: Runtime, state: State, input: TextInput) {
  const { now } = options;
  const at = now().toISOString(), id = `${options.source}-agent:${randomUUID()}`;
  const session: Conversation = { id, key: input.key ?? id, source: options.source, status: "active", title: [...input.text.trim().split(/\r?\n/, 1)[0]!].slice(0, 40).join(""), createdAt: at, lastActivityAt: at, messages: [], turns: [] };
  state.sessions.push(session);
  return session;
}
function messagePrompt(session: Conversation, input: TextInput) {
  const quoted = input.quotedExternalId ? session.messages.find(message => message.externalId === input.quotedExternalId) : undefined;
  if (input.quotedExternalId && !quoted) throw failure("not_found", "引用消息不属于当前会话。");
  if (quoted) throw failure("unavailable", "此会话暂不支持独立引用资料。");
  return input.text;
}
async function continueActiveTurn(options: Runtime, state: State, session: Conversation, { input, key, identity, prompt }: PromptedSend) {
  const { now } = options;
  const active = session.turns.find(turn => turn.active);
  if (!active) return;
  await refresh(options, state, session, active);
  if (!active.active) return;
  if (!active.runId || active.status !== "running") throw failure("conflict", "会话仍在排队或停止尚未确认，请等待状态更新。");
  const message: Message = { id: randomUUID(), direction: "in", text: input.text, createdAt: now().toISOString(), attachments: input.attachments ?? [], input: identity, requestKey: key, runId: active.runId, delivery: "pending" };
  session.messages.push(message); session.lastActivityAt = message.createdAt;
  await submit(options, state, session, message, { runId: active.runId, input: { kind: "message", text: prompt } });
  return { sessionId: session.id, messageId: message.id, runId: active.runId, queued: false };
}
async function enqueueTurn(options: Runtime, state: State, session: Conversation, { input, key, identity, prompt }: PromptedSend) {
  const { now } = options;
  const at = now().toISOString(), id = randomUUID();
  const message: Message = { id, direction: "in", text: input.text, createdAt: at, externalId: input.requestKey, attachments: input.attachments ?? [] };
  const turn: Turn = { id, key, text: input.text, prompt, input: identity, attachments: (input.attachments ?? []).flatMap(file => file && typeof file === "object" && "ref" in file && typeof file.ref === "string" ? [file.ref] : []), at, status: "pending", active: true, baseline: session.turns.at(-1)?.transcript ?? [], transcript: [], interactions: [] };
  turn.runRequest = { prompt, tools: await conversationTools(options), attachments: turn.attachments ?? [] };
  session.messages.push(message); session.turns.push(turn); session.lastActivityAt = at;
  await submit(options, state, session, message, { ...(session.contextId ? { contextId: session.contextId } : {}), ...turn.runRequest, lane: "foreground" }, turn);
  return result(session, turn, message);
}

function pendingExecution(turn: Turn): Execution {
  const base = { status: turn.status, active: turn.active, canContinue: false };
  return turn.continuationOf
    ? { ...base, runId: turn.continuationOf, pendingContinuation: { runId: turn.continuationOf, requestKey: turn.key } }
    : { ...base, runId: `pending:${turn.id}`, pendingAdmission: { requestKey: turn.key } };
}
type HistoryInput = { cursor?: string; limit?: number };
function messagePage(session: Conversation, { cursor, limit = 100 }: HistoryInput = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw failure("invalid", "History limit must be between 1 and 100");
  const end = cursor === undefined ? session.messages.length : session.messages.findIndex(message => message.id === cursor);
  if (end < 0) throw failure("invalid", "History cursor does not belong to this conversation");
  const start = Math.max(0, end - limit), items = session.messages.slice(start, end);
  return { items, nextCursor: start > 0 ? items[0]!.id : null };
}
/** Read only the entry-owned persisted journal; never refresh execution or delivery. */
async function historySnapshot(options: Runtime, id: string, input: HistoryInput = {}) {
  if (typeof id !== "string") throw failure("not_found", "Conversation not found");
  const session = owned(await load(options, id), id);
  const turn = session.turns.at(-1), view = turn ? execution(turn) : null;
  const { title, status, createdAt, lastActivityAt } = session;
  const page = messagePage(session, input);
  return {
    session: { id: session.id, title, status, source: session.source, createdAt, lastActivityAt },
    messages: page.items, nextCursor: page.nextCursor,
    execution: view ? { ...view, canContinue: view.canContinue && status === "active" } : null,
  };
}

/** Only the entry that owns a conversation may refresh its runs or deliver its replies. */
export function createAgentConversations(inputOptions: Options) {
  const options: Runtime = { ...inputOptions, now: inputOptions.now ?? (() => new Date()), source: inputOptions.source ?? "web" };
  const { dataDir, source, call } = options;
  let queue = Promise.resolve<unknown>(undefined);
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.catch(error => console.error(JSON.stringify({ component: source, event: "conversation_operation_failed", error: redactSensitiveText(String(error), 300) })));
    return next;
  }
  return {
    // SQLite readers see committed session rows; snapshots need not wait behind
    // network checks in the writer queue.
    list: async () => (await load(options, undefined, { summaries: true })).sessions.map(({ messages: _messages, turns: _turns, ...session }) => session).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)),
    session: async (id: string) => { const { messages: _messages, turns: _turns, ...session } = owned(await load(options, id), id); return session; },
    snapshot: (id: string, input?: HistoryInput) => historySnapshot(options, id, input),
    update: (id: string, input: { title?: string; status?: "ended" }) => serial(async () => {
      const state = await load(options, id), session = owned(state, id);
      if (input.title !== undefined) { if (!input.title.trim() || input.title.length > 200) throw failure("invalid", "Title must contain 1–200 characters"); session.title = input.title; }
      if (input.status === "ended") {
        for (const turn of session.turns.filter(turn => turn.active)) await refresh(options, state, session, turn);
        if (session.turns.some(turn => turn.active)) throw failure("conflict", "会话仍在处理或停止尚未确认。");
        session.status = "ended";
      }
      await save(dataDir, state); return { id: session.id, title: session.title, status: session.status };
    }),
    messages: (id: string, input?: HistoryInput) => serial(async () => {
      const state = await load(options, id), session = owned(state, id);
      await refreshSession(deliveryOperation(options), state, session);
      return messagePage(session, input).items;
    }),
    execution: (id: string, runId?: string | null) => serial(async () => {
      const state = await load(options, id), session = owned(state, id);
      const turn = runId ? session.turns.find(item => item.runId === runId) : session.turns.at(-1);
      if (!turn) return null;
      await refreshSession(deliveryOperation(options), state, session);
      const view = execution(turn) ?? pendingExecution(turn);
      const reply = !view.active && session.messages.find(message => message.id === `reply:${turn.id}`);
      return { ...view, canContinue: view.canContinue && session.status === "active", reply: reply ? reply.text : null };
    }),
    transcript: async (id: string) => owned(await load(options, id), id).turns.at(-1)?.transcript ?? [],
    send: (input: SendInput) => serial(async () => {
      validateText(input);
      const key = input.requestKey ?? randomUUID();
      const state = await load(options, input.session, input.session ? {} : { requestKey: key, key: input.key });
      const request = { input, key, identity: sendIdentity(input, key) };
      let session = findConversation(state, input, key);
      if (session) {
        const replay = await replaySend(options, state, session, request);
        if (replay) return replay;
      }
      session ??= newConversation(options, state, input);
      if (session.status === "ended") throw failure("conflict", "会话已结束，请新建会话。");
      const prepared = { ...request, prompt: messagePrompt(session, input) };
      return await continueActiveTurn(options, state, session, prepared) ?? enqueueTurn(options, state, session, prepared);
    }),
    poll: () => serial(async () => {
      const state = await load(options), operation = { ...deliveryOperation(options), background: true };
      for (const session of state.sessions) await refreshSession(operation, { sessions: [session] }, session);
      return state.sessions.some(session => session.turns.some(turn => turn.active || needsRefresh(session, turn) || hasPendingDelivery(turn))
        || session.messages.some(message => message.requestKey && (message.delivery === "pending" || message.delivery === "unknown")));
    }),
    runs: async (id?: string) => {
      const state = await load(options, id);
      const sessions = id ? [owned(state, id)] : state.sessions;
      return sessions.flatMap(session => session.turns.map(turn => ({ id: turn.runId, sessionId: session.id, sessionTitle: session.title,
        status: turn.status, active: turn.active, reason: turn.reason, phase: turn.phase, interactions: turn.interactions }))).filter(run => run.id);
    },
    interrupt: (runId: string) => serial(async () => {
      const state = await load(options, undefined, { runId });
      if (!state.sessions.some(session => session.turns.some(turn => turn.runId === runId))) throw failure("not_found", "Web run not found");
      return call("agent.stop", { runId }, { key: `${source}-stop:${runId}` });
    }),
    answer: (questionId: string, answer: unknown) => serial(async () => {
      const state = await load(options, undefined, { questionId }), turn = state.sessions.flatMap(session => session.turns).find(turn => turn.interactions.some(question => question.id === questionId));
      if (!turn?.runId) throw failure("not_found", "Web interaction not found");
      return call("agent.write", { runId: turn.runId, input: { kind: "answer", questionId, answer } }, { key: `${source}-answer:${questionId}` });
    }),
  };
}
