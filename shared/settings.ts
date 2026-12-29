import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const editSettings = defineSettings({
  id: "editor",
  scope: "host",
  version: 1,
  schema: z.object({ mode: z.enum(["composer", "panel", "inline"]).default("composer") }),
});

export type EditMode = z.infer<typeof editSettings.schema>["mode"];
