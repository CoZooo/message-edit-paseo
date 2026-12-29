import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const upload = z.object({
  type: z.literal("uploaded_file"),
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  path: z.string(),
  size: z.number().int().nonnegative(),
  role: z.literal("image").optional(),
});
const text = z.object({
  type: z.literal("text"),
  title: z.string(),
  text: z.string(),
  mimeType: z.literal("text/plain"),
  contextKind: z.literal("chat_history").optional(),
});

const message = z.object({
  agentId: z.string().min(1),
  epoch: z.string().min(1),
  seq: z.number().int().positive(),
  rowId: z.string().optional(),
});

export const imagePreview = defineRpc({
  name: "message.image-preview",
  permissions: ["workspace.write", "daemon.manage"],
  input: message.extend({
    imageId: z.string().min(1),
    revision: z.string().min(1),
    size: z.enum(["thumb", "large"]),
  }),
  output: z.string().nullable(),
});

const failure = z.discriminatedUnion("code", [
  z.object({ code: z.enum(["historyChanged", "attachmentCheckFailed", "attachmentsIncomplete"]) }),
  z.object({ code: z.literal("uploadUnavailable"), fileName: z.string() }),
]);

export const readAttachments = defineRpc({
  name: "message.attachments",
  permissions: ["workspace.write", "daemon.manage"],
  input: message,
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), attachments: z.array(z.discriminatedUnion("type", [upload, text])), revision: z.string() }),
    z.object({ ok: z.literal(false), error: failure }),
  ]),
});

export type Attachment = z.infer<typeof upload> | z.infer<typeof text>;
export type AttachmentFailure = z.infer<typeof failure>;
export type AttachmentRequest = z.infer<typeof readAttachments.input>;
export type AttachmentReader = (request: AttachmentRequest) => Promise<z.infer<typeof readAttachments.output>>;
