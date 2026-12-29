import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import type { Attachment, AttachmentReader } from "../shared/attachments.ts";
import { EditError, step, submitMessage, type SendOptions } from "./submission.ts";

export { EditError } from "./submission.ts";

type Agent = ReturnType<PluginPaseoApi["agents"]["ref"]>;
type Snapshot = NonNullable<ReturnType<Agent["current"]>>;
export type History = Awaited<ReturnType<Agent["timeline"]["listPrompts"]>>;

function changed(): never {
  throw new EditError("historyChanged", "reload");
}

export async function loadHistory(paseo: PluginPaseoApi, agentId: string): Promise<History> {
  try {
    return await paseo.agents.ref(agentId).timeline.listPrompts();
  } catch {
    throw new EditError("historyReadFailed", "reload");
  }
}

async function readPrompt(agent: Agent, history: History, seq: number) {
  const prompt = history.prompts.find((value) => value.seq === seq);
  if (!prompt) changed();
  // 索引只含预览。按游标取原文和前一行，回退后的序号不一定连续。
  const page = await agent.timeline.refetch({
    direction: "before",
    cursor: { epoch: history.epoch, seq: seq + 1 },
    limit: 2,
  });
  if (page.error) throw new EditError("readFailed", "reload");
  if (page.epoch !== history.epoch || page.reset || page.agentId !== agent.id) changed();
  const target = page.entries.find((entry) => entry.seqEnd === seq && entry.item.type === "user_message");
  if (!target || target.item.type !== "user_message" || target.timestamp !== prompt.timestamp) changed();
  const previous = page.entries.findLast((entry) => entry.seqEnd < target.seqStart);
  const { agent: source, window: timelineWindow } = page;
  if (!source || source.id !== agent.id || source.archivedAt) changed();
  const messageId = target.item.messageId;
  const canReplace = !!messageId && source.capabilities.supportsRewindConversation === true &&
    target.seqStart > (page.activeSegmentStartSeq ?? 0) &&
    !(target.turnId && previous?.turnId === target.turnId && previous.item.type === "user_message");
  return {
    source,
    selection: {
      agentId: agent.id,
      workspaceId: source.workspaceId,
      provider: source.provider,
      sessionId: source.persistence?.sessionId,
      history,
      seq,
      messageId,
      rowId: target.item.clientMessageId || messageId,
      turnId: target.turnId,
      text: target.item.text,
      imageIds: target.item.images?.map((image) => image.id) ?? [],
      canReplace,
      before: previous?.seqEnd,
      head: timelineWindow.maxSeq,
    },
  };
}

type Prompt = Awaited<ReturnType<typeof readPrompt>>["selection"];
export type Selection = Prompt & { attachments: Attachment[]; revision: string };

async function withAttachments(prompt: Prompt, read: AttachmentReader): Promise<Selection> {
  const { agentId, history, seq, rowId } = prompt;
  const result = await read({ agentId, epoch: history.epoch, seq, rowId }).catch(() => {
    throw new EditError("attachmentCheckFailed", "reload");
  });
  if (!result.ok) {
    const { error } = result;
    throw new EditError(error.code, "reload", error.code === "uploadUnavailable" ? error.fileName : undefined);
  }
  const ids = result.attachments.flatMap((a) => a.type === "uploaded_file" && a.role === "image" ? [a.id] : []);
  if (ids.length !== prompt.imageIds.length || ids.some((id, i) => id !== prompt.imageIds[i])) changed();
  return { ...prompt, attachments: result.attachments, revision: result.revision };
}

export async function loadById(
  paseo: PluginPaseoApi, agentId: string, history: History, rowId: string, read: AttachmentReader,
): Promise<Selection> {
  const agent = paseo.agents.ref(agentId);
  let index = history.prompts.length - 1;
  try {
    // 页面用客户端 ID 标记气泡，回退用服务端 ID。预览文字可能相同，不能用于匹配。
    while (index >= 0) {
      const cursor = { epoch: history.epoch, seq: history.prompts[index].seq + 1 };
      const page = await agent.timeline.refetch({ direction: "before", cursor, limit: 32 });
      if (page.error || page.reset || page.epoch !== history.epoch || page.agentId !== agentId) changed();
      const row = page.entries.find(({ item }) =>
        item.type === "user_message" && (item.clientMessageId || item.messageId) === rowId,
      );
      if (row) {
        const selected = await loadMessage(paseo, agentId, history, row.seqEnd, read);
        if (selected.rowId !== rowId) changed();
        return selected;
      }
      if (!page.hasOlder || !page.startCursor || page.startCursor.seq >= cursor.seq) changed();
      // 跳过两条用户消息之间的长段工具输出。
      while (index >= 0 && history.prompts[index].seq >= page.startCursor.seq) index--;
    }
    changed();
  } catch (error) {
    if (error instanceof EditError) throw error;
    throw new EditError("locateFailed", "reload");
  }
}

export async function loadMessage(
  paseo: PluginPaseoApi, agentId: string, history: History, seq: number, read: AttachmentReader,
): Promise<Selection> {
  try {
    const { selection } = await readPrompt(paseo.agents.ref(agentId), history, seq);
    return await withAttachments(selection, read);
  } catch (error) {
    if (error instanceof EditError) throw error;
    throw new EditError("readFailed", "reload");
  }
}

function samePrompts(current: History, expected: History["prompts"]) {
  return current.prompts.length === expected.length && current.prompts.every((prompt, i) =>
    prompt.seq === expected[i].seq && prompt.timestamp === expected[i].timestamp &&
    prompt.preview === expected[i].preview,
  );
}

async function verifySelection(agent: Agent, selection: Selection, read: AttachmentReader) {
  const [history, { source, selection: prompt }, fresh] = await Promise.all([
    agent.timeline.listPrompts(),
    readPrompt(agent, selection.history, selection.seq),
    withAttachments(selection, read),
  ]);
  if (history.epoch !== selection.history.epoch || !samePrompts(history, selection.history.prompts)) changed();
  if (prompt.head !== selection.head || prompt.messageId !== selection.messageId || prompt.rowId !== selection.rowId ||
      prompt.text !== selection.text || prompt.workspaceId !== selection.workspaceId ||
      prompt.provider !== selection.provider || prompt.sessionId !== selection.sessionId ||
      prompt.before !== selection.before || prompt.turnId !== selection.turnId ||
      JSON.stringify(prompt.imageIds) !== JSON.stringify(selection.imageIds)) changed();
  if (fresh.revision !== selection.revision || JSON.stringify(fresh.attachments) !== JSON.stringify(selection.attachments)) {
    throw new EditError("attachmentsChanged", "reload");
  }
  return { source, fresh: { ...fresh, canReplace: prompt.canReplace } };
}

function requireInactive(source: Snapshot) {
  if (source.pendingPermissions.length) {
    throw new EditError("approvalPending", "busy");
  }
  if (source.status === "initializing") {
    throw new EditError("initializing", "busy");
  }
  if (source.activeTurn || source.nextTurnPending || source.status === "running") {
    throw new EditError("taskRunning", "busy");
  }
  if (source.status !== "idle" && source.status !== "error" && source.status !== "closed") changed();
}

function checkSession(live: Snapshot | undefined, source: Snapshot): asserts live is Snapshot {
  if (!live || live.archivedAt || live.id !== source.id || live.workspaceId !== source.workspaceId ||
      live.provider !== source.provider || live.persistence?.sessionId !== source.persistence?.sessionId ||
      live.lastSettledTurnId !== source.lastSettledTurnId) changed();
  requireInactive(live);
}

async function checkReplacement(agent: Agent, source: Snapshot, selection: Selection) {
  const { canReplace, seq, history, turnId } = selection;
  if (!canReplace) {
    throw new EditError("cannotRewind", "fork");
  }
  requireInactive(source);
  const previous = history.prompts.findLast(prompt => prompt.seq < seq);
  // 同一轮中途追加的消息不能单独回退，前一条消息可能隔着工具调用。
  const [earlier, queue] = await Promise.all([
    turnId && previous ? readPrompt(agent, history, previous.seq) : null,
    agent.queue.list(),
  ]);
  if (turnId && earlier?.selection.turnId === turnId) {
    throw new EditError("sameTurn", "fork");
  }
  if (queue.items.length) {
    throw new EditError("queuePending", "retry");
  }
  const live = (await agent.refresh())?.agent;
  checkSession(live, source);
  return live;
}

async function replace(
  agent: Agent, source: Snapshot, selection: Selection, text: string, read: AttachmentReader, options: SendOptions,
) {
  const { messageId, seq, history } = selection;
  if (!messageId) changed();
  const live = await step(options, "checking", () => checkReplacement(agent, source, selection));
  if (live.status === "closed") {
    // 读取历史不会唤醒已关闭的会话。只有最新状态仍为关闭时才恢复，避免打断运行中的任务。
    if (!live.persistence?.sessionId || live.providerUnavailable) {
      throw new EditError("cannotRestore", "fork");
    }
    const reopened = await step(options, "restoring", () => agent.reload().catch(() => {
      throw new EditError("restoreFailed", "retry");
    }));
    checkSession(reopened?.agent, live);
    if (reopened.agent.status === "closed") {
      throw new EditError("cannotRestore", "fork");
    }
    // 恢复时 Paseo 会同步服务端历史，回退前必须重新确认目标、附件和队列。
    await step(options, "checking", async () => {
      const verified = await verifySelection(agent, selection, read);
      checkSession(verified.source, live);
      const ready = await checkReplacement(agent, verified.source, verified.fresh);
      if (ready.status === "closed") changed();
    });
  }
  const prefix = history.prompts.filter((prompt) => prompt.seq < seq);
  try {
    await step(options, "rewinding", () => agent.rewind({ messageId, mode: "conversation" }));
  } catch (error) {
    if (error instanceof EditError) throw error;
    if (error instanceof Error && error.message.includes("before the provider acknowledges")) {
      throw new EditError("messageUnconfirmed", "fork");
    }
    throw new EditError("rewindUnconfirmed", "reload");
  }

  // 回退与发送是两次独立操作，只有留下的消息与所选位置完全一致时才发送。
  try {
    const [remaining, snapshot, queue] = await step(options, "verifying", () => Promise.all([
      agent.timeline.listPrompts(), agent.refresh(), agent.queue.list(),
    ]));
    const current = snapshot?.agent;
    if (!current || current.archivedAt || current.provider !== source.provider ||
        current.workspaceId !== source.workspaceId || !samePrompts(remaining, prefix) ||
        queue.items.length) changed();
    requireInactive(current);
    if (current.status === "closed") changed();
  } catch {
    throw new EditError("historyUnconfirmed", "unknown");
  }
  await submitMessage(agent, text, selection.attachments, options);
  return { agentId: agent.id };
}

async function fork(
  paseo: PluginPaseoApi, agent: Agent, source: Snapshot, selection: Selection, text: string, options: SendOptions,
) {
  const { workspaceId, provider, runtimeInfo } = source;
  const model = source.model ?? runtimeInfo?.model;
  if (!workspaceId || !model) {
    throw new EditError("missingWorkspaceOrModel", "reload");
  }
  const attachments = [];
  if (selection.history.prompts[0].seq !== selection.seq) {
    if (selection.before === undefined) changed();
    const boundaryCursor = { epoch: selection.history.epoch, seq: selection.before };
    const context = await step(options, "preparing", () => agent.buildForkContext({ boundaryCursor }));
    if (!context.attachment || context.boundaryCursor?.epoch !== boundaryCursor.epoch ||
        context.boundaryCursor.seq !== boundaryCursor.seq) changed();
    // 自动标题可能取自刚被替换的消息，不把标题带进新上下文。
    attachments.push({
      ...context.attachment,
      text: context.attachment.text.replace(/^(<chat-history-summary>\n[^\n]*\n)Source agent: [^\n]*\n/, "$1"),
    });
  }
  const workspace = paseo.workspaces.ref(workspaceId);
  const request = {
    config: {
      provider: `${provider}/${model}`,
      modeId: source.currentModeId ?? runtimeInfo?.modeId ?? undefined,
      thinkingOptionId: source.thinkingOptionId ?? runtimeInfo?.thinkingOptionId ?? undefined,
      options: source.options,
    },
    prompt: text,
    attachments: [...attachments, ...selection.attachments],
  };
  try {
    const created = await step(options, "creating", () => workspace.agents.create(request));
    return { agentId: created.id };
  } catch (error) {
    if (error instanceof EditError) throw error;
    throw new EditError("creationUnconfirmed", "unknown");
  }
}

const pending = new Set<string>();
const submitted = new WeakSet<Selection>();

export async function resend(
  paseo: PluginPaseoApi, agentId: string, selection: Selection, text: string, mode: "replace" | "fork",
  read: AttachmentReader, options: SendOptions = {},
): Promise<{ agentId: string }> {
  if (!text.trim() && !selection.attachments.some(a => a.type === "uploaded_file" || !a.contextKind)) {
    throw new EditError("emptyMessage", "retry");
  }
  if (agentId !== selection.agentId || submitted.has(selection)) changed();
  if (pending.has(agentId)) throw new EditError("alreadySending", "retry");
  pending.add(agentId);
  try {
    const agent = paseo.agents.ref(agentId);
    const { source, fresh } = await step(options, "checking", () => verifySelection(agent, selection, read));
    const result = mode === "replace"
      ? await replace(agent, source, fresh, text, read, options)
      : await fork(paseo, agent, source, fresh, text, options);
    submitted.add(selection);
    return result;
  } catch (error) {
    if (error instanceof EditError) {
      if (error.recovery === "unknown") submitted.add(selection);
      throw error;
    }
    throw new EditError("checkFailed", "retry");
  } finally {
    pending.delete(agentId);
  }
}
