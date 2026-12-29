import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import en from "./locales/feedback.en.json";
import zhCN from "./locales/feedback.zh-CN.json";
import { EditError, type SendStage } from "./submission.ts";

const feedback = defineTranslations({ resources: { en, "zh-CN": zhCN satisfies typeof en } });

export function useFeedback() {
  const { t } = useTranslation(feedback);
  return {
    stageText: (stage: SendStage) => t(`stage.${stage}`),
    errorText(error: unknown, fallback: "read" | "send") {
      if (!(error instanceof EditError)) return t(fallback === "read" ? "error.readFailed" : "error.sendFailed");
      if (error.code === "uploadUnavailable") {
        return error.fileName ? t("error.uploadUnavailable", { fileName: error.fileName }) : t("error.attachmentsIncomplete");
      }
      return t(`error.${error.code}`);
    },
  };
}
