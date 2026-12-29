import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { useTranslation, type PluginChatFooterItemProps, type PluginClientContext, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Editor, EditPill } from "./client/editor.tsx";
import { attachPencils } from "./client/web.ts";
import { registerSettings, useEditMode } from "./client/settings.tsx";
import { controls } from "./client/controls.ts";
import type { EditMode } from "./shared/settings.ts";

type Openers = Map<string, () => void>;

function MessageActions(props: PluginChatFooterItemProps & { client: PluginClientContext; openers: Openers }) {
  const marker = useRef<View>(null);
  const [editing, select] = useState<{ messageId?: string; mode: EditMode }>();
  const mode = useEditMode();
  const { t } = useTranslation(controls);
  const pencilLabel = t("editMessage");
  const toast = useToast();
  const { foregroundMuted } = props.theme.colors;
  const onSelect = useRef<(messageId?: string) => void>(() => {});
  onSelect.current = messageId => {
    if (editing) return toast.show(t("finishEditing"));
    select({ messageId, mode: messageId ? mode : "panel" });
  };
  useEffect(() => {
    const show = () => onSelect.current();
    props.openers.set(props.agentId, show);
    return () => {
      if (props.openers.get(props.agentId) === show) props.openers.delete(props.agentId);
    };
  }, [props.agentId, props.openers]);
  useEffect(() => attachPencils(marker.current, id => onSelect.current(id), pencilLabel),
    [props.agentId, foregroundMuted, pencilLabel]);
  return (
    <>
      <View ref={marker} style={{ display: "none" }}>
        <Icon name="Pencil" size={16} color={foregroundMuted} />
      </View>
      {editing && (
        <Editor {...props} messageId={editing.messageId} placement={editing.mode}
          getComposer={() => props.client.composers({ agentId: props.agentId })[0]}
          close={() => select(undefined)} />
      )}
    </>
  );
}

export default function contribute(client: PluginClientContext) {
  const openers: Openers = new Map();
  function MobileEdit(props: PluginComposerPillItemProps) {
    const { t } = useTranslation(controls);
    if (Platform.OS !== "web") return <EditPill {...props} />;
    if (!props.layout.compact) return null;
    return <ComposerPill icon="Pencil" label={t("editMessage")} onPress={() => openers.get(props.agentId)?.()} />;
  }
  const pill = client.addComposerPillItem({ id: "edit", title: controls.message("editMessage"), Component: MobileEdit });
  if (Platform.OS !== "web") return pill;
  const settings = registerSettings(client);
  const entry = client.addChatFooterItem({
    id: "message-actions", Component: props => <MessageActions {...props} client={client} openers={openers} />,
  });
  return () => { entry(); settings(); pill(); openers.clear(); };
}
