import { useSettings, useTranslation, type PluginClientContext } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { editSettings, type EditMode } from "../shared/settings.ts";
import { controls } from "./controls.ts";

export function useEditPreference() {
  const settings = useSettings(editSettings);
  async function setMode(mode: EditMode) {
    if (settings.status !== "ready" || settings.saving) return false;
    if (settings.values.mode === mode) return true;
    return settings.save({ ...settings.values, mode }, settings.revision);
  }
  const mode: EditMode = settings.status === "ready" ? settings.values.mode : "composer";
  return { settings, mode, setMode };
}

export function useEditMode(): EditMode {
  return useEditPreference().mode;
}

function EditSettings() {
  const { settings, mode, setMode } = useEditPreference();
  const { t } = useTranslation(controls);
  return (
    <SettingsSection title={t("settings.title")}>
      <SettingsCard>
        {settings.status === "loading" ? (
          <SettingsRow label={t("settings.loading")} />
        ) : settings.status === "ready" ? (
          <SettingsSelect
            label={t("settings.location")}
            hint={t("settings.hint")}
            value={mode}
            options={[
              { label: t("settings.composer"), value: "composer" },
              { label: t("settings.panel"), value: "panel" },
              { label: t("settings.inline"), value: "inline" },
            ]}
            disabled={settings.saving}
            onValueChange={setMode}
          />
        ) : settings.status === "invalid" ? (
          <SettingsAction
            label={t("settings.invalid")}
            actionLabel={t("settings.reset")}
            disabled={settings.saving}
            onPress={settings.reset}
          />
        ) : (
          <SettingsAction label={t("settings.loadFailed")} actionLabel={t("settings.retry")} onPress={settings.reload} />
        )}
        {settings.saveError && (
          <SettingsAction label={t("settings.saveFailed")} actionLabel={t("settings.reload")} onPress={settings.reload} />
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

export function registerSettings(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "editor",
    title: controls.message("settings.title"),
    icon: "Pencil",
    Component: EditSettings,
  });
}
