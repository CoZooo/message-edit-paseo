import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useRpc, useTranslation, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { imagePreview, type Attachment } from "../shared/attachments.ts";
import type { Selection } from "./edit.ts";
import { controls } from "./controls.ts";

type Theme = PluginComposerPillItemProps["theme"];
type Props = { selection: Selection; theme: Theme; compact: boolean };

function Chip({ theme, name, type, children }: {
  theme: Theme; name: string; type?: string; children: ReactNode;
}) {
  const { colors, fontSize } = theme;
  return (
    <View style={[styles.chip, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
      {children}
      <Text numberOfLines={1} ellipsizeMode="middle"
        style={{ color: colors.foreground, flexShrink: 1, minWidth: 0, fontSize: fontSize?.base ?? 14 }}>{name}</Text>
      {!!type && <Text numberOfLines={1}
        style={{ color: colors.foregroundMuted, flexShrink: 0, fontSize: fontSize?.sm ?? 12 }}>{type}</Text>}
    </View>
  );
}

function fileType(name: string, mime?: string) {
  return (/\.([a-z0-9]{1,12})$/i.exec(name)?.[1] ?? mime?.split("/")[1] ?? "").toUpperCase();
}

function Photo({ selection, theme, compact, imageId, name, mime }: Props & { imageId: string; name: string; mime: string }) {
  const { t } = useTranslation(controls);
  const preview = useRpc(imagePreview);
  const { height } = useWindowDimensions();
  const [thumb, setThumb] = useState<string | null>();
  const [large, setLarge] = useState<string | null>();
  const [open, setOpen] = useState(false);
  const requests = useRef<{ thumb?: Promise<string | null>; large?: Promise<string | null> }>({});
  const { agentId, seq, rowId, revision, history: { epoch } } = selection;

  useEffect(() => {
    let active = true;
    const size = open ? "large" : "thumb";
    const request = requests.current[size] ??= preview({
      agentId, seq, epoch, rowId, imageId, revision, size,
    }).catch(() => null);
    request.then((uri) => {
      if (active) (open ? setLarge : setThumb)(uri);
    });
    return () => { active = false; };
  }, [agentId, seq, epoch, rowId, imageId, revision, open, preview]);

  const type = fileType(name, mime);
  const placeholder = <Icon name="Image" size={16} color={theme.colors.foregroundMuted} />;
  const visible = large || thumb;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={t("attachments.imageLabel", { name })} testID="edit-image-attachment"
        style={({ pressed }) => [compact && styles.touch, pressed && { opacity: 0.7 }]}
        onPress={() => setOpen(true)}>
        <Chip theme={theme} name={name} type={type}>
          {thumb ? <Image resizeMode="cover" source={{ uri: thumb }} onError={() => setThumb(null)}
            style={styles.thumb} /> : <View style={styles.thumb}>{placeholder}</View>}
        </Chip>
      </Pressable>
      {open && (
        <Modal title={name} open onOpenChange={setOpen}>
          <Modal.Content contentContainerStyle={{ padding: compact ? 12 : 18 }}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("attachments.close")}
              onPress={() => setOpen(false)} style={styles.preview}>
              {visible ? (
                <Image source={{ uri: visible }} resizeMode="contain"
                  style={{ width: "100%", height: Math.min(height * 0.58, 640) }}
                  onError={() => large ? setLarge(null) : setThumb(null)} />
              ) : large === null ? (
                <Text style={{ color: theme.colors.foregroundMuted }}>{t("attachments.unavailable")}</Text>
              ) : (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
                  {t("attachments.loading")}
                </Text>
              )}
            </Pressable>
          </Modal.Content>
        </Modal>
      )}
    </>
  );
}

function fileName(item: Attachment) {
  return (item.type === "text" ? item.title : item.fileName).split(/[\\/]/).at(-1)?.trim();
}

export function AttachmentStrip(props: Props) {
  const { t } = useTranslation(controls);
  const { selection, theme } = props;
  const { agentId, history, seq, rowId, revision } = selection;
  const items = selection.attachments.filter((item) =>
    item.type !== "text" || item.contextKind !== "chat_history");
  if (!items.length) return null;
  const identity = JSON.stringify([agentId, history.epoch, seq, rowId, revision]);
  return (
    <ScrollView key={identity} horizontal style={styles.strip} contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled">
      {items.map((item, i) => {
        if (item.type === "uploaded_file" && item.role === "image") {
          return <Photo key={item.id + ":" + i} {...props} imageId={item.id} name={fileName(item) || t("attachments.image")} mime={item.mimeType} />;
        }
        const text = item.type === "text";
        const title = fileName(item);
        const name = title || t(text ? "attachments.text" : "attachments.file");
        const label = title ? t(text ? "attachments.textLabel" : "attachments.fileLabel", { name }) : name;
        return (
          <View key={i} accessible accessibilityLabel={label}>
            <Chip name={name} theme={theme} type={fileType(name)}>
              <Icon name={text ? "FileText" : "Paperclip"} size={16} color={theme.colors.foregroundMuted} />
            </Chip>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  strip: { flexGrow: 0, flexShrink: 0, width: "100%", minWidth: 0, maxWidth: "100%" },
  content: { alignItems: "center", gap: 8 },
  chip: {
    flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, maxWidth: 260,
    height: 28, borderRadius: 6, borderWidth: 1, paddingHorizontal: 8,
  },
  touch: { minHeight: 40, justifyContent: "center" },
  thumb: { width: 18, height: 18, borderRadius: 3, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  preview: { alignItems: "center", justifyContent: "center", minHeight: 70 },
});
