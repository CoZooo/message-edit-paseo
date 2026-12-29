import { resolve } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { imagePreview, readAttachments, type Attachment, type AttachmentRequest } from "./shared/attachments.ts";
import { editSettings } from "./shared/settings.ts";
import { AttachmentError, checkUpload, readExtras } from "./server/attachments.ts";
import { preview } from "./server/preview.ts";

async function messageRow(request: AttachmentRequest, { paseo }: PluginHandlerContext) {
  // 按调用者的会话权限核对目标，客户端不能指定文件路径。
  const { agentId, seq, epoch, rowId } = request;
  const page = await paseo.agents.ref(agentId).timeline.refetch({
    direction: "before", cursor: { epoch, seq: seq + 1 }, limit: 1,
  });
  const row = page.entries.find(entry => entry.seqEnd === seq);
  if (page.error || page.reset || page.agentId !== agentId || page.epoch !== epoch ||
      !row || row.item.type !== "user_message" || (row.item.clientMessageId || row.item.messageId) !== rowId) {
    throw new AttachmentError({ code: "historyChanged" });
  }
  return { item: row.item, timestamp: row.timestamp };
}

export default function contribute(server: PluginServerContext) {
  server.registerSettings(editSettings);
  const home = resolve(server.dataDir, "../..");
  server.handle(imagePreview, async (request, context) => {
    try {
      const { item } = await messageRow(request, context);
      const images = item.images ?? [];
      const index = images.findIndex(image => image.id === request.imageId);
      const revision = request.revision.split(",")[index];
      if (index < 0 || !revision) return null;
      return await preview(home, { ...images[index], type: "uploaded_file", role: "image" }, revision, request.size);
    } catch {
      return null;
    }
  });
  server.handle(readAttachments, async (request, context) => {
    try {
      const row = await messageRow(request, context);
      const attachments: Attachment[] = (row.item.images ?? []).map(image => ({
        type: "uploaded_file", role: "image", ...image,
      }));
      attachments.push(...readExtras(home, request, row.timestamp, row.item.text));
      const versions = [];
      for (const item of attachments) {
        if (item.type === "uploaded_file") versions.push(await checkUpload(home, item));
      }
      return { ok: true as const, attachments, revision: versions.join(",") };
    } catch (error) {
      const failure = error instanceof AttachmentError ? error.failure : { code: "attachmentCheckFailed" as const };
      return { ok: false as const, error: failure };
    }
  });
  return () => {};
}
