import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import type { Attachment } from "../shared/attachments.ts";
import type en from "./locales/feedback.en.json";

type Agent = ReturnType<PluginPaseoApi["agents"]["ref"]>;

export class EditError extends Error {
  readonly code: keyof typeof en.error;
  readonly recovery: "reload" | "fork" | "unknown" | "retry" | "busy";
  readonly fileName?: string;

  constructor(code: EditError["code"], recovery: EditError["recovery"], fileName?: string) {
    super(code);
    this.code = code;
    this.recovery = recovery;
    this.fileName = fileName;
  }
}

export type SendStage = keyof typeof en.stage;
export interface SendOptions {
  signal?: AbortSignal;
  onStage?: (stage: SendStage) => void;
}

export function canStopWaiting(stage: SendStage) {
  return stage === "checking" || stage === "restoring" || stage === "preparing";
}

const timeouts = {
  checking: [10_000, "checkTimeout"],
  restoring: [20_000, "restoreTimeout"],
  rewinding: [15_000, "rewindTimeout"],
  verifying: [10_000, "historyUnconfirmed"],
  sending: [10_000, "deliveryUnconfirmed"],
  preparing: [10_000, "prepareTimeout"],
  creating: [20_000, "creationUnconfirmed"],
} as const;

// 每次只等待一项写操作或一组只读检查。超时后，即使旧请求返回也不能进入下一步。
export async function step<T>(
  options: SendOptions, stage: keyof typeof timeouts, run: () => Promise<T>,
): Promise<T> {
  const [ms, code] = timeouts[stage];
  const cancellable = canStopWaiting(stage);
  const signal = cancellable ? options.signal : undefined;
  const cancelled = () => new EditError("cancelled", "retry");
  const startingWrite = stage === "rewinding" || stage === "creating";
  if ((cancellable || startingWrite) && options.signal?.aborted) throw cancelled();
  options.onStage?.(stage);
  if (signal?.aborted) throw cancelled();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(cancelled());
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(new EditError(code, cancellable ? "retry" : "unknown")), ms);
      run().then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

async function accepted(agent: Agent, id: string) {
  const [timeline, queue] = await Promise.allSettled([
    agent.timeline.refetch({ direction: "tail", limit: 32, timeoutMs: 1800 }),
    agent.queue.list({ timeout: 1800 }),
  ]);
  if (queue.status === "fulfilled" && queue.value.items.some(item => item.id === id)) return true;
  return timeline.status === "fulfilled" && !timeline.value.error && timeline.value.agentId === agent.id &&
    timeline.value.entries.some(({ item }) =>
      item.type === "user_message" && (item.clientMessageId === id || item.messageId === id));
}

export async function submitMessage(
  agent: Agent, text: string, attachments: Attachment[], options: SendOptions,
) {
  const messageId = globalThis.crypto?.randomUUID?.() ?? `edit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  try {
    await step(options, "sending", () => new Promise<void>((resolve, reject) => {
      // 主机可能先写入历史或队列再回复。只核对本次 ID，绝不补发。
      async function confirm() {
        if (finished) return;
        options.onStage?.("confirming");
        if (await accepted(agent, messageId)) resolve();
        else if (!finished) timer = setTimeout(confirm, 2000);
      }
      timer = setTimeout(confirm, 1000);
      agent.send(text, { messageId, activeTurnBehavior: "queue", attachments }).then(resolve, reject);
    }));
  } catch (error) {
    if (error instanceof EditError) throw error;
    throw new EditError("deliveryUnconfirmed", "unknown");
  } finally {
    finished = true;
    clearTimeout(timer);
  }
}
