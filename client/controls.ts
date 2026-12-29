import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/controls.en.json";
import zhCN from "./locales/controls.zh-CN.json";

export const controls = defineTranslations({ resources: { en, "zh-CN": zhCN satisfies typeof en } });
