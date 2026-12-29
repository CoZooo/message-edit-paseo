import { constants } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Attachment, AttachmentFailure, AttachmentRequest } from "../shared/attachments.ts";

export class AttachmentError extends Error {
  readonly failure: AttachmentFailure;

  constructor(failure: AttachmentFailure) {
    super(failure.code);
    this.failure = failure;
  }
}

export type Upload = Extract<Attachment, { type: "uploaded_file" }>;

function incomplete(): never {
  throw new AttachmentError({ code: "attachmentsIncomplete" });
}

function addText(items: Attachment[], value: string) {
  const text = value.replace(/^\n+|\n+$/g, "");
  if (!text) return;
  const file = /^Workspace file: (.+?)(?:\nLines: \d+-\d+)?$/.exec(text);
  if (/^Uploaded file: .+\nPath: /m.test(text)) incomplete();
  items.push({ type: "text", mimeType: "text/plain", title: file ? basename(file[1]) : "", text });
}

// 历史消息只公开图片。其余附件在服务端回显中位于正文之后，分支历史位于正文之前。
export function restoreExtras(body: string, echo: string): Attachment[] {
  if (/…\[truncated(?: [^\]]+)?\]/.test(echo) || /…\[truncated(?: [^\]]+)?\]/.test(body)) incomplete();
  const items: Attachment[] = [];
  if (echo === body) return items;
  const history = /^<chat-history-summary>\n[\s\S]*?\n<\/chat-history-summary>(?=\n|$)/.exec(echo);
  if (history && !body.startsWith(history[0])) {
    items.push({ type: "text", mimeType: "text/plain", title: "", contextKind: "chat_history", text: history[0] });
    echo = echo.slice(history[0].length).replace(/^\n+/, "");
  }
  if (body && echo !== body && !echo.startsWith(body + "\n")) incomplete();
  const rest = echo.slice(body.length);
  const descriptor = /^Uploaded file: ([^\r\n]+)\nPath: ([^\r\n]+)\nMIME: ([^\r\n]*)\nSize: (\d+) bytes$/gm;
  let offset = 0;
  for (const match of rest.matchAll(descriptor)) {
    addText(items, rest.slice(offset, match.index));
    const [, fileName, path, mimeType, size] = match;
    items.push({ type: "uploaded_file", id: basename(dirname(path)), fileName, path, mimeType, size: Number(size) });
    offset = match.index + match[0].length;
  }
  addText(items, rest.slice(offset));
  return items;
}

export function readExtras(
  home: string, request: AttachmentRequest, timestamp: string, text: string,
): Attachment[] {
  const db = new DatabaseSync(join(home, "paseo.db"), { readOnly: true });
  try {
    const record = db.prepare(`
      SELECT r.row FROM timeline_rows r JOIN timeline_scopes s ON r.scope_id = s.id
      WHERE s.agent_id = ? AND s.subagent_id IS NULL AND s.epoch = ?
        AND r.seq_start = ? AND r.retired_by IS NULL AND r.item_type = 'user_message'
    `).get(request.agentId, request.epoch, request.seq);
    if (typeof record?.row !== "string") incomplete();
    const row = JSON.parse(record.row);
    if (row.timestamp !== timestamp || row.item.text !== text ||
        (row.item.clientMessageId || row.item.messageId) !== request.rowId) incomplete();
    return restoreExtras(text, row.providerPromptText ?? text);
  } finally {
    db.close();
  }
}

export function checkUpload(home: string, file: Upload): Promise<string> {
  return withUpload(home, file, (_, revision) => revision);
}

export async function withUpload<T>(
  home: string, file: Upload, read: (handle: FileHandle, revision: string) => T | Promise<T>,
): Promise<T> {
  try {
    const uploads = resolve(home, "uploads");
    const root = await realpath(uploads);
    if (!/^upload_[\da-f-]+$/i.test(file.id) || !isAbsolute(file.path) ||
        !file.fileName || basename(file.path) !== file.fileName ||
        ![uploads, root].some(base => join(base, file.id, file.fileName) === file.path) ||
        await realpath(file.path) !== join(root, file.id, file.fileName)) incomplete();
    const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size !== BigInt(file.size) ||
          (file.role === "image" && (file.size < 1 || file.size > 50 * 1024 * 1024))) incomplete();
      return await read(handle, [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"));
    } finally {
      await handle.close();
    }
  } catch {
    throw new AttachmentError({ code: "uploadUnavailable", fileName: file.fileName });
  }
}
