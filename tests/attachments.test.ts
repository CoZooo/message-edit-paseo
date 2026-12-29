import assert from "node:assert/strict";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { AttachmentError, checkUpload, readExtras, restoreExtras, type Upload } from "../server/attachments.ts";

const file: Upload = {
  type: "uploaded_file", id: "upload_abc", fileName: "report.txt", size: 3,
  mimeType: "text/plain", path: join(tmpdir(), "uploads", "upload_abc", "report.txt"),
};
const descriptor = `Uploaded file: report.txt\nPath: ${file.path}\nMIME: text/plain\nSize: 3 bytes`;
const note = { type: "text", mimeType: "text/plain", title: "", text: "补充说明" };

test("剥离原正文，保留分支历史、文件和附加文本；无正文也能还原", () => {
  const history = "<chat-history-summary>\n之前的内容\n</chat-history-summary>";
  const suffix = descriptor + "\n\n补充说明";
  assert.deepEqual(restoreExtras("原文\n第二行", history + "\n\n原文\n第二行\n" + suffix), [
    { ...note, contextKind: "chat_history", text: history }, file, note,
  ]);
  assert.deepEqual(restoreExtras("", suffix), [file, note]);
  assert.deepEqual(restoreExtras(descriptor, descriptor), []);
  assert.throws(() => restoreExtras("原文", "原文不同\n" + suffix), AttachmentError);
  assert.throws(() => restoreExtras("", descriptor + "…[truncated 200 chars]"), AttachmentError);
});

test("同文同时间的消息只读取选中行的附件，拒绝过期的行标识和已回退的消息", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-edit-rows-"));
  const db = new DatabaseSync(join(home, "paseo.db"));
  try {
    db.exec(`
      CREATE TABLE timeline_scopes(id, agent_id, subagent_id, epoch);
      CREATE TABLE timeline_rows(scope_id, seq_start, retired_by, item_type, row);
      INSERT INTO timeline_scopes VALUES (1, 'source', NULL, 'epoch');
    `);
    const insert = db.prepare("INSERT INTO timeline_rows VALUES (1, ?, ?, 'user_message', ?)");
    for (const seq of [1, 4, 9]) {
      insert.run(seq, seq === 9 ? 10 : null, JSON.stringify({
        timestamp: "time", item: { text: "原文", clientMessageId: "row-" + seq, messageId: "server-" + seq },
        providerPromptText: "原文\n" + (seq === 4 ? "补充说明" : "其他附件"),
      }));
    }
    const request = { agentId: "source", epoch: "epoch", seq: 4, rowId: "row-4" };
    assert.deepEqual(readExtras(home, request, "time", "原文"), [note]);
    for (const patch of [{ rowId: "row-1" }, { epoch: "old" }, { seq: 9, rowId: "row-9" }]) {
      assert.throws(() => readExtras(home, { ...request, ...patch }, "time", "原文"), AttachmentError);
    }
  } finally {
    db.close();
  }
});

test("上传引用必须匹配原文件和大小，同大小改写后版本改变", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-edit-upload-"));
  const folder = join(home, "uploads", file.id);
  const upload = { ...file, path: join(folder, file.fileName) };
  await mkdir(folder, { recursive: true });
  await assert.rejects(checkUpload(home, upload), (error: unknown) =>
    error instanceof AttachmentError && error.failure.code === "uploadUnavailable" &&
    error.failure.fileName === upload.fileName);
  await writeFile(upload.path, "abc");
  const revision = await checkUpload(home, upload);
  await assert.rejects(checkUpload(home, { ...upload, id: "upload_def" }), AttachmentError);
  await assert.rejects(checkUpload(home, { ...upload, size: 4 }), AttachmentError);
  await writeFile(upload.path, "xyz");
  await utimes(upload.path, 0, 0);
  assert.notEqual(await checkUpload(home, upload), revision);
});
