import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import type { Attachment, AttachmentReader } from "../shared/attachments.ts";
import { EditError, loadById, loadHistory, resend } from "../client/edit.ts";

function fixture() {
  const agentId = "source";
  const epoch = "chat-v1";
  const source = {
    id: agentId, status: "error", pendingPermissions: [] as { requestId: string }[], workspaceId: "workspace",
    persistence: { sessionId: "session-1" }, lastSettledTurnId: "turn-9",
    activeTurn: null as { turnId: string } | null, nextTurnPending: false, providerUnavailable: false,
    provider: "codex", model: "test", capabilities: { supportsRewindConversation: true },
  };
  const effects: string[] = [];
  const deliveries: Attachment[][] = [];
  const rows = [1, 4, 9].map((seq) => ({
    seqStart: seq, seqEnd: seq, turnId: "turn-" + seq, timestamp: String(seq),
    item: {
      type: "user_message", messageId: "server-" + seq, clientMessageId: "row-" + seq,
      text: "同一段话", images: [] as { id: string }[],
    },
  }));
  const control = {
    queued: false, rewind: "ok", lostAck: false, badBoundary: false,
    queuedId: "", sentId: "",
    onRefresh: () => {}, onReload: () => {},
  };
  const agent = {
    id: agentId,
    async refresh() {
      control.onRefresh();
      return { agent: structuredClone(source) };
    },
    async reload() {
      effects.push("reload");
      source.status = "idle";
      control.onReload();
      return { agent: structuredClone(source) };
    },
    queue: { list: async () => ({ items: control.queued || control.queuedId ? [{ id: control.queuedId }] : [] }) },
    timeline: {
      listPrompts: async () => ({
        epoch,
        prompts: rows.map(({ seqStart, timestamp, item }) => ({ seq: seqStart, timestamp, preview: item.text })),
      }),
      refetch: async ({ cursor, limit }: { cursor?: { seq: number }; limit?: number }) => {
        const available = cursor ? rows.filter((r) => r.seqStart < cursor.seq) : rows;
        const entries = available.slice(cursor ? -2 : -(limit ?? 32));
        return {
          epoch, agentId, agent: structuredClone(source), entries, hasOlder: available.length > entries.length,
          startCursor: { epoch, seq: entries[0]?.seqStart }, window: { maxSeq: rows.at(-1)?.seqEnd ?? 0 },
        };
      },
    },
    async rewind({ messageId, mode }: { messageId: string; mode: string }) {
      effects.push(mode + ":" + messageId);
      if (control.rewind === "reject") throw new Error("Cannot rewind before the provider acknowledges the submitted prompt");
      if (control.rewind === "ok") rows.splice(rows.findIndex((r) => r.item.messageId === messageId));
    },
    async send(text: string, { attachments, messageId }: { attachments: Attachment[]; messageId: string }) {
      control.sentId = messageId;
      deliveries.push(attachments);
      effects.push("send:" + text);
      if (control.lostAck) throw new Error("timeout");
    },
    async buildForkContext({ boundaryCursor }: { boundaryCursor: { seq: number } }) {
      const body = rows.filter((row) => row.seqEnd <= boundaryCursor.seq).map((row) => row.item.messageId);
      return {
        attachment: { text: "<chat-history-summary>\nHistory\nSource agent: 旧内容\n" + body.join(",") },
        boundaryCursor: control.badBoundary ? null : boundaryCursor,
      };
    },
  };
  const workspace = {
    agents: {
      async create({ prompt, attachments }: { prompt: string; attachments: Attachment[] }) {
        deliveries.push(attachments);
        effects.push("fork:" + prompt + ":" + (attachments[0]?.type === "uploaded_file" ? "" : attachments[0]?.text ?? ""));
        return { id: "new" };
      },
    },
  };
  const api = { agents: { ref: () => agent }, workspaces: { ref: () => workspace } } as unknown as PluginPaseoApi;
  async function select(id: string, read: AttachmentReader = async () => ({ ok: true, attachments: [], revision: "" })) {
    const history = await loadHistory(api, agentId);
    const selection = await loadById(api, agentId, history, id, read);
    return (mode: "replace" | "fork" = "replace", text = "修订", options?: Parameters<typeof resend>[6]) =>
      resend(api, agentId, selection, text, mode, read, options);
  }
  return { effects, control, source, rows, select, deliveries, agent };
}

const recovery = (value: EditError["recovery"]) => (error: unknown) =>
  error instanceof EditError && error.recovery === value;

test("相同文字跨页时仍按点中的行回退，双击只发送一次", async () => {
  const f = fixture();
  const submit = await f.select("row-1");
  const first = submit();
  await assert.rejects(submit(), recovery("retry"));
  await first;
  assert.deepEqual(f.effects, ["conversation:server-1", "send:修订"]);
});

test("同一段文字原样重试，回退保留此前两条", async () => {
  const f = fixture();
  await (await f.select("row-9"))("replace", "同一段话");
  assert.deepEqual(f.rows.map((row) => row.seqStart), [1, 4]);
  assert.deepEqual(f.effects, ["conversation:server-9", "send:同一段话"]);
});

test("分支使用前一条实际记录，排除标题、目标和后续内容；首条没有历史附件", async () => {
  const f = fixture();
  await (await f.select("row-4"))("fork");
  await (await f.select("row-1"))("fork");
  assert.deepEqual(f.effects, ["fork:修订:<chat-history-summary>\nHistory\nserver-1", "fork:修订:"]);
});

test("空白、运行中、队列未空以及消息已变化均不能触发回退", async () => {
  const f = fixture();
  const submit = await f.select("row-4");
  await assert.rejects(submit("replace", "  \n"), recovery("retry"));
  f.source.status = "running";
  await assert.rejects(submit(), recovery("busy"));
  f.source.status = "idle";
  f.control.queued = true;
  await assert.rejects(submit(), recovery("retry"));
  f.control.queued = false;
  f.rows.pop();
  await assert.rejects(submit(), recovery("reload"));
  await assert.rejects(f.select("row-9"), recovery("reload"));
  assert.deepEqual(f.effects, []);
});

test("只支持连同文件回退时禁止替换，无法确认分支边界时也不发送", async () => {
  const f = fixture();
  f.source.capabilities.supportsRewindConversation = false;
  f.control.badBoundary = true;
  const submit = await f.select("row-4");
  await assert.rejects(submit(), recovery("fork"));
  await assert.rejects(submit("fork"), recovery("reload"));
  assert.deepEqual(f.effects, []);
});

test("同一轮内追加的消息不得连带回退上一条", async () => {
  const f = fixture();
  f.rows[2].turnId = f.rows[1].turnId;
  await assert.rejects((await f.select("row-9"))(), recovery("fork"));
  assert.deepEqual(f.effects, []);
});

test("原消息未确认或回退后原文仍在时不追加新文", async () => {
  for (const mode of ["reject", "unchanged"]) {
    const f = fixture();
    f.control.rewind = mode;
    await assert.rejects((await f.select("row-9"))(), recovery(mode === "reject" ? "fork" : "unknown"));
    assert.deepEqual(f.effects, ["conversation:server-9"]);
  }
});

test("发送确认丢失时禁止再次提交", async () => {
  const f = fixture();
  f.control.lostAck = true;
  const submit = await f.select("row-9");
  await assert.rejects(submit(), recovery("unknown"));
  await assert.rejects(submit(), recovery("reload"));
  assert.deepEqual(f.effects, ["conversation:server-9", "send:修订"]);
});

// 模拟主机已经执行请求，但客户端迟迟收不到响应。
function holdReply() {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  function hold<Args extends unknown[], T>(call: (...args: Args) => Promise<T>) {
    return async (...args: Args) => {
      const value = await call(...args);
      await gate;
      return value;
    };
  }
  return { hold, release };
}

test("取消核对、恢复或分支准备后，迟到的响应不能回退、发送或创建分支", { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stage of ["checking", "restoring", "preparing"]) {
    const { agent, source, select, effects } = fixture();
    const { hold, release } = holdReply();
    const submit = await select("row-9");
    if (stage === "checking") agent.timeline.listPrompts = hold(agent.timeline.listPrompts);
    if (stage === "restoring") {
      source.status = "closed";
      agent.reload = hold(agent.reload);
    }
    if (stage === "preparing") agent.buildForkContext = hold(agent.buildForkContext);
    const controller = new AbortController();
    const stages: string[] = [];
    const pending = submit(stage === "preparing" ? "fork" : "replace", "修订", {
      signal: controller.signal, onStage: value => stages.push(value),
    });
    await nextTurn();
    assert.equal(stages.at(-1), stage);
    controller.abort();
    await assert.rejects(pending);
    release();
    await nextTurn();
    assert.deepEqual(effects, stage === "restoring" ? ["reload"] : []);
  }
});

test("回退、回退后核对或发送超时后结果不明，迟到的响应不继续执行", { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stage of ["rewinding", "verifying", "sending"]) {
    const { agent, select, effects } = fixture();
    const { hold, release } = holdReply();
    const submit = await select("row-9");
    if (stage === "rewinding") agent.rewind = hold(agent.rewind);
    if (stage === "verifying") {
      const list = agent.timeline.listPrompts;
      agent.timeline.listPrompts = () => effects.length ? hold(list)() : list();
    }
    if (stage === "sending") agent.send = hold(agent.send);
    const pending = assert.rejects(submit(), recovery("unknown"));
    await nextTurn();
    t.mock.timers.tick(30_000);
    await pending;
    release();
    await nextTurn();
    await assert.rejects(submit(), recovery("reload"));
    assert.deepEqual(effects, stage === "sending" ? ["conversation:server-9", "send:修订"] : ["conversation:server-9"]);
  }
});

test("发送迟迟未确认时，只按本次消息 ID 确认时间线或队列，不凭相同文字判断", { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = new Set<string>();
  for (const match of ["clientMessageId", "messageId", "queue", "unrelated"] as const) {
    const { agent, control, rows, select, effects } = fixture();
    const { hold, release } = holdReply();
    agent.send = hold(agent.send);
    const submit = await select("row-9");
    const stages: string[] = [];
    const pending = submit("replace", "同一段话", { onStage: stage => stages.push(stage) });
    let accepted = false;
    void pending.then(() => { accepted = true; }, () => {});
    await nextTurn();
    const id = control.sentId;
    assert.ok(id && !seen.has(id));
    seen.add(id);
    if (match === "queue") control.queuedId = id;
    else {
      const last = structuredClone(rows.at(-1)!);
      last.seqStart = last.seqEnd = 10;
      last.item.messageId = "server-10";
      last.item.clientMessageId = "client-10";
      if (match !== "unrelated") last.item[match] = id;
      rows.push(last);
    }
    t.mock.timers.tick(1000);
    await nextTurn();
    assert.equal(stages.at(-1), "confirming");
    assert.equal(accepted, match !== "unrelated", match);
    if (match === "unrelated") {
      const timeout = assert.rejects(pending, recovery("unknown"));
      t.mock.timers.tick(30_000);
      await timeout;
    } else {
      assert.deepEqual(await pending, { agentId: "source" });
    }
    release();
    await nextTurn();
    assert.deepEqual(effects, ["conversation:server-9", "send:同一段话"]);
  }
});

function mixedFixture() {
  const f = fixture();
  const target = f.rows[1].item;
  target.text = "";
  target.images = [{ id: "red" }, { id: "green" }];
  const attachments: Attachment[] = [
    ...target.images.map(({ id }) => ({
      type: "uploaded_file" as const, role: "image" as const, id,
      path: "/" + id, fileName: id + ".png", size: 70, mimeType: "image/png",
    })),
    { type: "uploaded_file", id: "report", fileName: "report.txt", path: "/report", size: 3, mimeType: "text/plain" },
    { type: "text", title: "说明", text: "补充说明", mimeType: "text/plain" },
  ];
  const state = { attachments, revision: "v1", missing: false };
  const read: AttachmentReader = async (request) => {
    assert.deepEqual(request, { agentId: "source", epoch: "chat-v1", seq: 4, rowId: "row-4" });
    return state.missing
      ? { ok: false, error: { code: "uploadUnavailable", fileName: "report.txt" } }
      : { ok: true, attachments: state.attachments, revision: state.revision };
  };
  return { ...f, state, read };
}

test("未运行的已关闭会话只恢复一次，再回退并携原附件发送", async () => {
  const f = mixedFixture();
  f.source.status = "closed";
  const submit = await f.select("row-4", f.read);
  assert.deepEqual(f.effects, []);
  await submit();
  assert.deepEqual(f.effects, ["reload", "conversation:server-4", "send:修订"]);
  assert.deepEqual(f.deliveries, [f.state.attachments]);
  assert.deepEqual(f.rows.map(row => row.seqStart), [1]);
});

test("从已关闭会话创建分支不唤醒或回退原会话", async () => {
  const f = fixture();
  f.source.status = "closed";
  await (await f.select("row-4"))("fork");
  assert.deepEqual(f.effects, ["fork:修订:<chat-history-summary>\nHistory\nserver-1"]);
});

test("没有可恢复的会话或提供方不可用时，不尝试唤醒", async () => {
  for (const unavailable of [true, false]) {
    const f = fixture();
    f.source.status = "closed";
    if (unavailable) f.source.providerUnavailable = true;
    else f.source.persistence.sessionId = "";
    await assert.rejects((await f.select("row-4"))(), recovery("fork"));
    assert.deepEqual(f.effects, []);
  }
});

test("待处理的任务、权限、队列或刷新时才开始的任务均不允许恢复或回退", async () => {
  for (const reason of ["active", "next", "permission", "queued", "running-on-refresh"]) {
    const f = fixture();
    f.source.status = "closed";
    const submit = await f.select("row-9");
    if (reason === "active") f.source.activeTurn = { turnId: "turn-10" };
    if (reason === "next") f.source.nextTurnPending = true;
    if (reason === "permission") f.source.pendingPermissions.push({ requestId: "approval" });
    if (reason === "queued") f.control.queued = true;
    if (reason === "running-on-refresh") f.control.onRefresh = () => { f.source.status = "running"; };
    await assert.rejects(submit(), reason);
    assert.deepEqual(f.effects, [], reason);
  }
});

test("恢复失败、仍关闭或恢复后消息、附件、会话变化时均不回退不发送", async () => {
  for (const reason of ["failed", "closed", "message", "attachment", "session", "running", "queued"]) {
    const f = mixedFixture();
    f.source.status = "closed";
    const submit = await f.select("row-4", f.read);
    f.control.onReload = () => {
      if (reason === "failed") throw new Error("无法恢复");
      if (reason === "closed") f.source.status = "closed";
      if (reason === "message") f.rows[1].item.messageId = "different";
      if (reason === "attachment") f.state.revision = "v2";
      if (reason === "session") f.source.persistence.sessionId = "session-2";
      if (reason === "running") f.source.status = "running";
      if (reason === "queued") f.control.queued = true;
    };
    await assert.rejects(submit(), reason);
    assert.deepEqual(f.effects, ["reload"], reason);
  }
});

test("仅附件的消息可直接重发；分支只在原附件之前加一次历史", async () => {
  for (const mode of ["replace", "fork"] as const) {
    const f = mixedFixture();
    await (await f.select("row-4", f.read))(mode, "");
    const history = mode === "fork" ? [{ text: "<chat-history-summary>\nHistory\nserver-1" }] : [];
    assert.deepEqual(f.deliveries, [[...history, ...f.state.attachments]]);
  }
});

test("编辑期间文件缺失、版本改变或附件被替换均不得先回退或另发", async () => {
  const f = mixedFixture();
  const submit = await f.select("row-4", f.read);
  const originals = f.state.attachments;
  f.state.missing = true;
  await assert.rejects(submit(), (error: unknown) =>
    error instanceof EditError && error.recovery === "reload" &&
    error.code === "uploadUnavailable" && error.fileName === "report.txt");
  f.state.missing = false;
  f.state.revision = "v2";
  await assert.rejects(submit(), recovery("reload"));
  f.state.revision = "v1";
  f.state.attachments = originals.slice(1);
  await assert.rejects(submit(), recovery("reload"));
  f.state.attachments = originals.slice(0, -1);
  await assert.rejects(submit("fork"), recovery("reload"));
  await assert.rejects(submit(), recovery("reload"));
  assert.deepEqual(f.effects, []);
});
