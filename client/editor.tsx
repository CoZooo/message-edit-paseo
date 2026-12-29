import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View, TextInput as InlineInput } from "react-native";
import { defineTranslations, useAgent, useComposers, usePaseo, useRpc, useTranslation, type PluginComposer, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, FlatList, Icon, Modal, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { readAttachments } from "../shared/attachments.ts";
import { AttachmentStrip } from "./attachments.tsx";
import { EditError, loadById, loadHistory, loadMessage, resend, type History, type Selection } from "./edit.ts";
import { afterDraftUpdate, positionEditor, positionAttachmentSend, showSendSpinner } from "./web.ts";
import { canStopWaiting, type SendStage } from "./submission.ts";
import { controls as controlMessages } from "./controls.ts";
import { useFeedback } from "./feedback.ts";
import en from "./locales/editor.en.json";
import zhCN from "./locales/editor.zh-CN.json";
import type { EditMode } from "../shared/settings.ts";

type Props = PluginComposerPillItemProps;
const messages = defineTranslations({ resources: { en, "zh-CN": zhCN satisfies typeof en } });
type Notice = "empty" | "draftFiles" | { error: unknown; fallback: "read" | "send" };
type Mode = "replace" | "fork";
type Current = { history: History; selection: Selection; text: string; mode: Mode };
type LoadRequest = { history?: History; seq?: number; messageId?: string; original?: Selection };
type EditorProps = Pick<Props, "agentId" | "theme" | "layout" | "navigation"> & {
  close(): void;
  messageId?: string;
  placement?: EditMode;
  getComposer?(): PluginComposer | undefined;
};

export function EditPill(props: Props) {
  const { t } = useTranslation(controlMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      <ComposerPill icon="Pencil" label={t("editMessage")} onPress={() => setOpen(true)} />
      {open && (
        <Editor key={props.host.id + ":" + props.agentId} {...props} close={() => setOpen(false)} />
      )}
    </>
  );
}

function time(timestamp: string, locale: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

function draftKey(selection: Selection) {
  return selection.rowId ? "row:" + selection.rowId : selection.history.epoch + ":" + selection.seq;
}

export function Editor(props: EditorProps) {
  return <EditorSession key={JSON.stringify([props.agentId, props.messageId])} {...props} />;
}

function EditorSession({ agentId, theme, layout, navigation, close, messageId, placement = "panel", getComposer }: EditorProps) {
  const { t, locale } = useTranslation(messages);
  const { t: label } = useTranslation(controlMessages);
  const { stageText, errorText } = useFeedback();
  const paseo = usePaseo();
  const getAttachments = useRpc(readAttachments);
  const toast = useToast();
  const [request, setRequest] = useState<LoadRequest>({ messageId });
  const [current, setCurrent] = useState<Current>();
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState<Notice>();
  const [recovery, setRecovery] = useState<EditError["recovery"]>();
  const busy = useAgent(agentId, agent =>
    agent.status === "running" || agent.status === "initializing" || !!agent.pendingPermissions?.length,
  );
  useEffect(() => {
    if (recovery === "busy" && (busy === false || current?.mode === "fork")) {
      setNotice(undefined);
      setRecovery(undefined);
    }
  }, [busy, current?.mode, recovery]);
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState<SendStage>();
  const sending = stage !== undefined;
  const canStop = stage && canStopWaiting(stage);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const lock = useRef(false);
  const drafts = useRef(new Map<string, { seq: number; original: string; text: string }>());
  const [composer] = useComposers({ agentId });
  const [fallback, setFallback] = useState(false);
  const panel = placement === "panel" || fallback;
  const native = placement === "composer" && !fallback;
  const controls = useRef<View>(null);
  const attachmentSend = useRef<View>(null);
  const spinner = useRef<View>(null);
  const heldDraft = useRef<string | undefined>(undefined);
  const slot = useRef<ReturnType<typeof positionEditor>>(undefined);
  function cancel() {
    if (!lock.current) close();
    else if (canStop) pending.current?.abort();
  }
  const latest = useRef({ submit, cancel, getComposer });
  latest.current = { submit, cancel, getComposer };

  useLayoutEffect(() => {
    if (placement === "panel" || !messageId || fallback) return;
    const position = positionEditor(controls.current, placement, messageId, {
      submit: () => { void latest.current.submit(); },
      cancel: () => latest.current.cancel(),
      busy: () => lock.current,
    });
    if (!position) {
      setFallback(true);
      return;
    }
    slot.current = position;
    return () => {
      position.dispose();
      slot.current = undefined;
      if (heldDraft.current !== undefined) {
        latest.current.getComposer?.()?.setPrompt(heldDraft.current);
        heldDraft.current = undefined;
      }
    };
  }, [placement, messageId, fallback]);

  useLayoutEffect(() => {
    if (!native || !current || !slot.current || heldDraft.current !== undefined) return;
    const input = latest.current.getComposer?.();
    if (!input) {
      setFallback(true);
      return;
    }
    heldDraft.current = input.prompt;
    try {
      input.setPrompt(current.text);
      const end = current.text.length;
      void input.focus({ selection: { start: end, end } }).catch(() => {
        if (slot.current) toast.show(t("focus"));
      });
    } catch {
      setFallback(true);
    }
  }, [native, current, toast, t]);

  useEffect(() => {
    let disposed = false;
    async function read() {
      const history = request.history ?? await loadHistory(paseo, agentId);
      if (disposed) return;
      const latest = history.prompts.at(-1);
      if (!latest) {
        if (request.messageId !== undefined || request.seq !== undefined) {
          throw new EditError("messageNotFound", "reload");
        }
        setNotice("empty");
        return;
      }
      const selection: Selection = request.messageId !== undefined
        ? await loadById(paseo, agentId, history, request.messageId, getAttachments)
        : await loadMessage(paseo, agentId, history, request.seq ?? latest.seq, getAttachments);
      if (placement === "composer") await afterDraftUpdate();
      if (disposed) return;
      const original = request.original;
      if (original && (original.text !== selection.text || draftKey(original) !== draftKey(selection))) {
        throw new EditError("originalChanged", "unknown");
      }
      const saved = drafts.current.get(draftKey(selection));
      setCurrent({
        history, selection,
        text: saved?.original === selection.text ? saved.text : selection.text,
        mode: selection.seq === latest.seq && selection.canReplace ? "replace" : "fork",
      });
      setNotice(undefined);
      setRecovery(undefined);
    }
    read().catch((error) => {
      if (disposed) return;
      setNotice({ error, fallback: "read" });
      setRecovery(error instanceof EditError && error.recovery === "unknown" ? "unknown" : "reload");
    }).finally(() => {
      if (!disposed) setLoading(false);
    });
    return () => { disposed = true; };
  }, [paseo, agentId, request, getAttachments, placement]);

  function readMessage(next: LoadRequest) {
    setPicking(false);
    setSearch("");
    setLoading(true);
    setRequest(next);
  }

  function reload() {
    if (!current || (request.seq !== undefined && request.seq !== current.selection.seq)) {
      readMessage({ ...request, history: undefined });
      return;
    }
    const { selection } = current;
    readMessage({ messageId: selection.rowId, seq: selection.seq, original: selection });
  }

  const blocked = recovery === "unknown" || recovery === "reload";
  const attachments = current?.selection.attachments.filter(
    (item) => item.type !== "text" || item.contextKind !== "chat_history",
  ) ?? [];
  const text = native && heldDraft.current !== undefined ? composer?.prompt ?? "" : current?.text ?? "";
  const disabled = (!text.trim() && !attachments.length) || blocked || loading || sending;
  const attachmentOnly = native && !text.trim() && !!attachments.length && !blocked && !loading;
  useLayoutEffect(() => {
    if (attachmentOnly) return positionAttachmentSend(controls.current, attachmentSend.current);
  }, [attachmentOnly]);
  useLayoutEffect(() => {
    if (native && sending) return showSendSpinner(controls.current, spinner.current);
  }, [native, sending]);
  async function submit() {
    if (!current || blocked || loading || lock.current) return;
    lock.current = true;
    if (native) {
      await afterDraftUpdate();
      if (!slot.current) return;
    }
    const value = native ? getComposer?.()?.prompt : current.text;
    if (value === undefined || (!value.trim() && !attachments.length)) {
      lock.current = false;
      return;
    }
    if (native && (heldDraft.current === undefined || slot.current?.hasDraftFiles())) {
      setNotice("draftFiles");
      lock.current = false;
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setNotice(undefined);
    setRecovery(undefined);
    let target;
    try {
      target = await resend(paseo, agentId, current.selection, value, current.mode, getAttachments, {
        signal: controller.signal,
        onStage: next => {
          if (!canStopWaiting(next)) pending.current = null;
          setStage(next);
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      const action = error instanceof EditError ? error.recovery : "unknown";
      setNotice({ error, fallback: "send" });
      setRecovery(action);
      if (action === "fork") setCurrent({ ...current, mode: "fork" });
      return;
    } finally {
      pending.current = null;
      setStage(undefined);
      lock.current = false;
    }
    close();
    if (target.agentId !== agentId) {
      try {
        if (navigation) navigation.openAgent({ agentId: target.agentId });
        else toast.show(t("openChat"));
      } catch {
        toast.show(t("openChat"));
      }
    }
  }

  const { colors, fontSize } = theme;
  const base = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };
  const muted = { color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 12 };
  const field = { ...base, backgroundColor: colors.surface0, borderColor: colors.border };
  const surface = { backgroundColor: colors.surface1 };
  const padding = layout.compact ? 16 : 20;
  const prompts = current?.history.prompts ?? [];
  const seq = current?.selection.seq;
  const index = prompts.findIndex((p) => p.seq === seq);
  const replace = current?.mode === "replace";
  const canReplace = current?.selection.canReplace && recovery !== "fork";
  const picker = picking && current;
  const query = search.trim().toLowerCase();
  const modified = picker && new Set(Array.from(drafts.current.values(), (draft) => draft.seq));
  const files = current && <AttachmentStrip selection={current.selection} theme={theme} compact={layout.compact} />;
  const small = layout.compact ? styles.touch : styles.small;
  const progress = stage && <Text accessibilityLiveRegion="polite" style={muted}>{stageText(stage)}</Text>;
  const dismiss = (!sending || canStop) && (
    <Pressable accessibilityRole="button" style={panel ? [styles.button, layout.compact && styles.touch] : small}
      onPress={cancel}>
      <Text style={base}>{t(canStop ? "stop" : blocked || !current ? "close" : "cancel")}</Text>
    </Pressable>
  );
  const action = !native && !blocked && current && !loading && !sending && (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={submit}
      style={({ pressed }) => [styles.button, !panel && small, layout.compact && styles.touch, {
        backgroundColor: colors.accent, opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      }]}>
      <Text style={[panel ? base : muted, { color: colors.accentForeground, fontWeight: "600" }]}>
        {t(replace ? "replace" : "fork")}
      </Text>
    </Pressable>
  );
  const alert = !!notice && !loading && (
    <Text accessibilityRole="alert" selectable style={[base, { color: colors.statusDanger }]}>
      {typeof notice === "string" ? t(notice) : errorText(notice.error, notice.fallback)}
    </Text>
  );

  if (!panel) {
    return (
      <View style={{ display: "none" }}>
        <View ref={spinner} collapsable={false} pointerEvents="none" style={styles.spinner}>
          {native && sending && (
            <ActivityIndicator testID="edit-send-spinner" size={16} color={colors.accentForeground}
              accessibilityLabel={t("processing")} />
          )}
        </View>
        {native && (
          <Pressable ref={attachmentSend} accessibilityRole="button" accessibilityLabel={t("send")}
            testID="edit-attachment-send" onPress={submit} disabled={disabled}
            style={{ width: layout.compact ? 36 : 28, height: layout.compact ? 36 : 28, borderRadius: 20,
              backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.5 : 1 }}>
            <Icon name="ArrowUp" size={layout.compact ? 18 : 16} color={colors.accentForeground} />
          </Pressable>
        )}
        <View ref={controls} testID="message-edit-controls" collapsable={false}
          style={[styles.controls, native ? { paddingBottom: 8 } : [field, styles.bubble]]}>
          {loading ? <Text style={muted}>{t("loading")}</Text> : current && (
            <>
              {!native && (
                <InlineInput multiline autoFocus editable={!sending} accessibilityLabel={t("body")}
                  value={current.text} onChangeText={text => setCurrent({ ...current, text })}
                  style={[base, styles.input, field, { height: layout.compact ? 110 : 134,
                    fontSize: fontSize?.content ?? 15, textAlignVertical: "top" }]} />
              )}
              {files}
            </>
          )}
          {alert}
          <View style={[styles.row, styles.between]}>
            <View style={styles.row}>
              {(!layout.compact || !canReplace || blocked) && (
                <Text style={muted}>{index === prompts.length - 1 ? label("editMessage") : t("editNumber", { number: index + 1 })}</Text>
              )}
              {canReplace && !blocked && current && (
                <View style={[styles.tabs, surface]}>
                  {(["replace", "fork"] as const).map(mode => (
                    <Pressable key={mode} accessibilityRole="radio" disabled={sending}
                      accessibilityState={{ checked: mode === current.mode }}
                      style={[styles.button, small, mode === current.mode && { backgroundColor: colors.surface0 }]}
                      onPress={() => setCurrent({ ...current, mode })}>
                      <Text style={[muted, mode === current.mode && { color: colors.foreground }]}>
                        {t(mode === "replace" ? "currentChat" : "newChat")}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
            <View style={[styles.row, styles.actions]}>
              {dismiss}
              {recovery === "reload" && !loading && (
                <Pressable accessibilityRole="button" style={[small, surface]} onPress={reload}>
                  <Text style={base}>{t("reload")}</Text>
                </Pressable>
              )}
              {action}
            </View>
          </View>
          {progress}
          {current && !blocked && !sending && (
            <Text style={muted}>{t(replace ? "replaceHint" : "forkHint")}</Text>
          )}
        </View>
      </View>
    );
  }

  return (
    <Modal
      title={picker ? t("choose") : label("editMessage")}
      open
      onOpenChange={(open) => { if (!open) cancel(); }}
    >
      <Modal.Content scrollable={!picker} contentContainerStyle={{ padding, gap: layout.compact ? 10 : 14 }}>
        {picker ? (
          <>
            <View style={styles.row}>
              <Pressable accessibilityRole="button" accessibilityLabel={t("back")} hitSlop={8}
                onPress={() => { setSearch(""); setPicking(false); }}>
                <Icon name="ArrowLeft" size={19} color={colors.foreground} />
              </Pressable>
              <TextInput
                autoFocus accessibilityLabel={t("search")} placeholder={t("search")}
                placeholderTextColor={colors.foregroundMuted} value={search} onChangeText={setSearch}
                style={[styles.input, field, { flex: 1 }]}
              />
            </View>
            <FlatList
              style={{ flex: 1, minHeight: 0 }}
              keyboardShouldPersistTaps="handled"
              data={prompts.filter((p) => p.preview.toLowerCase().includes(query)).reverse()}
              keyExtractor={(item) => String(item.seq)}
              ListEmptyComponent={<Text style={muted}>{t("noMatches")}</Text>}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button" accessibilityState={{ selected: item.seq === seq }}
                  style={({ pressed }) => [styles.message, (pressed || item.seq === seq) && surface]}
                  onPress={() => {
                    if (item.seq !== seq) readMessage({ history: current.history, seq: item.seq });
                    else { setPicking(false); setSearch(""); }
                  }}
                >
                  <View style={styles.row}>
                    <Text style={muted}>{time(item.timestamp, locale)}</Text>
                    {modified && modified.has(item.seq) && <Text style={muted}>{t("modified")}</Text>}
                    {item.seq === seq && <Icon name="Check" size={15} color={colors.foreground} />}
                  </View>
                  <Text numberOfLines={2} style={base}>{item.preview || t("noText")}</Text>
                </Pressable>
              )}
            />
          </>
        ) : (
          <>
            {loading ? <Text style={muted}>{t("loading")}</Text> : current && (
              <>
                <View style={[styles.row, styles.between]}>
                  <Text style={muted}>
                    {index === prompts.length - 1 ? t("latest") : t("messageNumber", { number: index + 1 })}
                    {" · "}{time(prompts[index].timestamp, locale)}
                  </Text>
                  {prompts.length > 1 && !blocked && (
                    <Pressable accessibilityRole="button" accessibilityLabel={t("choose")}
                      style={styles.row} disabled={sending} hitSlop={6} onPress={() => setPicking(true)}>
                      <Text style={base}>{t("choose")}</Text>
                      <Icon name="ChevronDown" size={15} color={colors.foreground} />
                    </Pressable>
                  )}
                </View>
                <TextInput
                  key={seq}
                  accessibilityLabel={t("body")}
                  autoFocus={!layout.compact} multiline editable={!sending} value={current.text}
                  placeholder={t("placeholder")} placeholderTextColor={colors.foregroundMuted}
                  style={[styles.input, field, {
                    height: layout.compact ? 110 : 166, fontSize: layout.compact ? Math.max(16, fontSize?.content ?? 16) : fontSize?.content ?? 15,
                    lineHeight: Math.round((fontSize?.content ?? 15) * 1.55), textAlignVertical: "top",
                  }]}
                  onChangeText={(text) => {
                    const { seq, text: original } = current.selection;
                    const key = draftKey(current.selection);
                    if (text === original) drafts.current.delete(key);
                    else drafts.current.set(key, { seq, original, text });
                    setCurrent({ ...current, text });
                  }}
                />
                {files}
                {!blocked && (
                  <View style={{ gap: 8 }}>
                    {canReplace && (
                      <View style={[styles.tabs, surface]}>
                        {(["replace", "fork"] as const).map((mode) => {
                          const active = current.mode === mode;
                          const color = active ? colors.foreground : colors.foregroundMuted;
                          return (
                            <Pressable
                              key={mode} disabled={sending} accessibilityRole="radio"
                              accessibilityState={{ checked: active }}
                              style={[styles.row, styles.tab, layout.compact && styles.touch, active && { backgroundColor: colors.surface0 }]}
                              onPress={() => setCurrent({ ...current, mode })}
                            >
                              <Icon name={mode === "replace" ? "Replace" : "GitBranch"} size={15} color={color} />
                              <Text style={[base, { color }]}>{t(mode === "replace" ? "currentChat" : "newChat")}</Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
                    <Text style={[muted, { lineHeight: Math.round(muted.fontSize * 1.55) }]}>
                      {t(replace ? "replaceHint" : "forkHint")}
                    </Text>
                  </View>
                )}
              </>
            )}
            {alert}
            <View style={[styles.row, styles.actions]}>
              {progress}
              {dismiss}
              {blocked && current?.text.trim() ? (
                <Pressable accessibilityRole="button" style={[styles.button, surface]}
                  onPress={() => copyText(current.text).then(
                    () => toast.show(t("copied")),
                    () => toast.error(t("copyFailed")),
                  )}>
                  <Text style={base}>{t("copy")}</Text>
                </Pressable>
              ) : null}
              {recovery === "reload" && !loading && (
                <Pressable accessibilityRole="button" style={[styles.button, surface]}
                  onPress={reload}>
                  <Text style={base}>{t("reload")}</Text>
                </Pressable>
              )}
              {action}
            </View>
          </>
        )}
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  spinner: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  controls: { gap: 8, width: "100%", minWidth: 0 },
  bubble: { padding: 12, borderRadius: 14, borderWidth: 1 },
  small: { minHeight: 28, paddingHorizontal: 10, justifyContent: "center", borderRadius: 7 },
  touch: { minHeight: 40, paddingHorizontal: 9, justifyContent: "center", borderRadius: 9 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  between: { justifyContent: "space-between", flexWrap: "wrap" },
  actions: { justifyContent: "flex-end", flexWrap: "wrap" },
  input: { borderWidth: 1, borderRadius: 10, padding: 12 },
  message: { padding: 12, gap: 5, borderRadius: 8 },
  tabs: { padding: 3, borderRadius: 10, flexDirection: "row" },
  tab: { flex: 1, justifyContent: "center", borderRadius: 8, minHeight: 36 },
  button: { borderRadius: 9, minHeight: 38, justifyContent: "center", paddingHorizontal: 14 },
});
