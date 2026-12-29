import { Platform } from "react-native";

interface InputEvent {
  target: WebNode;
  type: string;
  key: string;
  keyCode: number;
  isComposing: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  repeat: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

// 仅桌面和网页有原生消息操作栏，观察范围限定在当前会话的滚动容器内。
interface WebNode {
  ownerDocument: {
    createElement(tag: string): WebNode;
    defaultView: {
      matchMedia(query: string): { matches: boolean };
      MutationObserver: new (cb: (records: { addedNodes: ArrayLike<WebNode> }[]) => void) => {
        observe(node: WebNode, options: { childList: boolean; subtree: boolean }): void;
        disconnect(): void;
      };
    };
  };
  nodeType: number;
  style: { cssText: string; opacity: string; display: string };
  parentElement: WebNode | null;
  children: ArrayLike<WebNode>;
  isConnected: boolean;
  closest(selector: string): WebNode | null;
  matches(selector: string): boolean;
  querySelector(selector: string): WebNode | null;
  querySelectorAll(selector: string): ArrayLike<WebNode>;
  getAttribute(key: string): string | null;
  setAttribute(key: string, value: string): void;
  removeAttribute(key: string): void;
  cloneNode(deep: boolean): WebNode;
  append(child: WebNode): void;
  prepend(child: WebNode): void;
  remove(): void;
  addEventListener(name: string, listener: (event: InputEvent) => void, capture?: boolean): void;
  removeEventListener(name: string, listener: (event: InputEvent) => void, capture?: boolean): void;
}

function findComposer(chat: WebNode) {
  // 分屏时只认和该时间线共用一个面板的输入框。
  for (let parent = chat.parentElement; parent; parent = parent.parentElement) {
    const roots = parent.querySelectorAll('[data-testid="message-input-root"]');
    if (!roots.length) continue;
    if (roots.length === 1 && parent.querySelectorAll(chatSelector).length === 1) return roots[0];
    break;
  }
}

interface EditHandlers {
  cancel(): void;
  submit(): void;
  busy(): boolean;
}

// Paseo 的网页输入框在绘制后才发布草稿，立即读取会少最后一次输入。
export function afterDraftUpdate(): Promise<void> {
  if (Platform.OS !== "web") return Promise.resolve();
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

const sendIcon = "svg.lucide-arrow-up,svg.lucide-corner-down-left";
const sendLabel = /^(发送消息|消息排队|发送并引导|发送并中断|Send message|Queue message|Send and steer|Send and interrupt)$/;

export function showSendSpinner(ref: unknown, indicator: unknown) {
  if (Platform.OS !== "web" || !ref || !indicator) return;
  const spinner = indicator as WebNode;
  const holder = spinner.parentElement;
  const root = (ref as WebNode).closest('[data-testid="message-input-root"]');
  if (!root || !holder) return;

  let restore: (() => void) | undefined;
  const mount = () => {
    const button = Array.from(root.querySelectorAll("button")).findLast(node =>
      !node.closest('[data-testid="message-edit-controls"]') && !!node.querySelector(sendIcon),
    );
    const icon = button?.querySelector(sendIcon);
    if (button && icon && spinner.parentElement === button && icon.style.opacity === "0") return;
    restore?.();
    restore = undefined;
    if (!button || !icon) return;
    const opacity = icon.style.opacity;
    const busy = button.getAttribute("aria-busy");
    icon.style.opacity = "0";
    button.setAttribute("aria-busy", "true");
    button.append(spinner);
    restore = () => {
      holder.append(spinner);
      icon.style.opacity = opacity;
      if (busy === null) button.removeAttribute("aria-busy");
      else button.setAttribute("aria-busy", busy);
    };
  };

  // 宿主可能在等待期间重建发送按钮。只跟随当前输入框的箭头，不覆盖停止按钮。
  const observer = new root.ownerDocument.defaultView.MutationObserver(mount);
  const timer = setTimeout(() => {
    mount();
    observer.observe(root, { childList: true, subtree: true });
  }, 250);
  return () => {
    clearTimeout(timer);
    observer.disconnect();
    restore?.();
  };
}

function intercept(root: WebNode, controls: WebNode, handlers: EditHandlers) {
  const listen = (event: InputEvent) => {
    const target = event.target;
    const key = event.type === "keydown";
    const editor = target.closest('[data-prompt-editor], textarea');
    if (event.type === "beforeinput") {
      if (editor && handlers.busy()) event.preventDefault();
      return;
    }
    if (key && event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      handlers.cancel();
      return;
    }
    if (key && editor) {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
      if (!event.ctrlKey && !event.metaKey && root.ownerDocument.defaultView.matchMedia("(pointer: coarse)").matches) {
        // 软键盘回车用于换行。
        event.stopImmediatePropagation();
        return;
      }
    } else {
      const button = target.closest("button");
      if (!button || button.closest('[data-testid="message-edit-controls"]') === controls) return;
      if (!button.querySelector(sendIcon) && !sendLabel.test(button.getAttribute("aria-label") ?? "")) return;
      if (key && event.key !== "Enter" && event.key !== " ") return;
    }
    // 长按会先于 click 走排队或引导分支，按下时就阻断原生处理。
    event.stopImmediatePropagation();
    if (event.type === "click" || key) {
      event.preventDefault();
      if (!event.repeat) handlers.submit();
    }
  };
  const events = ["keydown", "beforeinput", "pointerdown", "mousedown", "touchstart", "click"];
  for (const event of events) root.addEventListener(event, listen, true);
  return () => {
    for (const event of events) root.removeEventListener(event, listen, true);
  };
}

// 只有原附件而没有正文时，宿主会把发送箭头换成语音按钮。
export function positionAttachmentSend(ref: unknown, arrow: unknown) {
  if (Platform.OS !== "web" || !ref || !arrow) return;
  const root = (ref as WebNode).closest('[data-testid="message-input-root"]');
  const button = arrow as WebNode;
  const holder = button.parentElement;
  if (!root || !holder) return;
  let replaced: WebNode | null = null;
  let display = "";
  function restore() {
    if (replaced) replaced.style.display = display;
    replaced = null;
    holder!.append(button);
  }
  function place() {
    if (button.parentElement !== holder && button.isConnected) return;
    const voice = root!.querySelector("svg.lucide-audio-lines")?.closest("button");
    if (voice?.parentElement) {
      replaced = voice;
      display = voice.style.display;
      voice.style.display = "none";
      voice.parentElement.append(button);
      return;
    }
    // 没有启用语音的主机仍保留工具栏末尾的空槽。
    const attach = root!.querySelector('[data-testid="message-input-attach-button"]');
    const group = attach?.parentElement?.parentElement;
    const right = group?.parentElement?.children[1];
    if (!right || right === group || right.querySelector(sendIcon)) return;
    right.append(button);
  }
  const observer = new root.ownerDocument.defaultView.MutationObserver(place);
  observer.observe(root, { childList: true, subtree: true });
  place();
  return () => { observer.disconnect(); restore(); };
}

export function positionEditor(
  ref: unknown, mode: "inline" | "composer", messageId: string, handlers: EditHandlers,
) {
  if (Platform.OS !== "web" || !ref) return;
  const controls = ref as WebNode;
  const holder = controls.parentElement;
  const chat = holder?.closest(chatSelector);
  const root = chat && findComposer(chat);
  if (!holder || !chat || !root) return;
  if (mode === "composer") {
    if (!root.querySelector("[data-prompt-editor]")) return;
    root.prepend(controls);
    const stop = intercept(root, controls, handlers);
    return {
      hasDraftFiles: () => !!root.querySelector('[data-testid="composer-attachment-tray"]'),
      dispose() {
        stop();
        holder.append(controls);
      },
    };
  }

  let mounted: WebNode | undefined;
  let hidden: { node: WebNode; display: string }[] = [];
  function reveal() {
    for (const { node, display } of hidden) node.style.display = display;
    hidden = [];
  }
  function place() {
    if (mounted?.isConnected && mounted.closest("[data-message-id]")?.getAttribute("data-message-id") === messageId) return;
    const next = Array.from(chat!.querySelectorAll('[data-testid="user-message"]')).find(node =>
      node.closest("[data-message-id]")?.getAttribute("data-message-id") === messageId,
    );
    if (next === mounted && controls.parentElement !== holder) return;
    reveal();
    mounted = next;
    if (next) {
      hidden = Array.from(next.children).filter(node => node !== controls).map(node => ({ node, display: node.style.display }));
      for (const { node } of hidden) node.style.display = "none";
      next.append(controls);
    } else {
      // 虚拟列表卸载目标行时保留正在编辑的文字和取消入口。
      root!.prepend(controls);
    }
  }
  place();
  const stop = intercept(controls, controls, handlers);
  const observer = new chat.ownerDocument.defaultView.MutationObserver(place);
  observer.observe(chat, { childList: true, subtree: true });
  return {
    hasDraftFiles: () => false,
    dispose() {
      observer.disconnect();
      stop();
      holder.append(controls);
      reveal();
    },
  };
}

const chatSelector = '[data-testid="agent-chat-scroll"]';
const barSelector = '[data-testid="user-message-trailing-row"]';
const pencilSelector = '[data-testid="edit-and-resend-pencil"]';

export function attachPencils(ref: unknown, select: (messageId: string) => void, label: string) {
  if (Platform.OS !== "web" || !ref) return;
  const anchor = ref as WebNode;
  const chat = anchor.closest?.(chatSelector);
  if (!chat) return;
  const doc = anchor.ownerDocument;

  function mount(bar: WebNode) {
    if (bar.closest(chatSelector) !== chat || bar.querySelector(pencilSelector)) return;
    const icon = anchor.querySelector("svg");
    if (!icon) return;
    const row = bar.closest("[data-history-row-id][data-message-id]");
    if (!row || row.getAttribute("data-plugin-row")) return;
    const button = doc.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
    button.setAttribute("data-testid", "edit-and-resend-pencil");
    button.style.cssText = "display:flex;align-items:center;justify-content:center;cursor:pointer;background:none;border:0;padding:4px;margin-right:-4px;border-radius:5px";
    if (doc.defaultView.matchMedia("(pointer: coarse)").matches) {
      button.style.cssText += ";min-width:40px;height:40px;touch-action:manipulation;margin-right:-8px";
    }
    button.append(icon.cloneNode(true));
    button.addEventListener("pointerenter", () => { button.style.opacity = "0.72"; });
    button.addEventListener("pointerleave", () => { button.style.opacity = "1"; });
    button.addEventListener("click", () => {
      const id = row.getAttribute("data-message-id");
      if (id && bar.closest(chatSelector) === chat &&
          bar.closest('[data-testid="user-message"]')?.getAttribute("aria-busy") !== "true") select(id);
    });
    bar.append(button);
  }

  const observer = new doc.defaultView.MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node.nodeType !== 1) continue;
        if (node.matches(barSelector)) mount(node);
        else Array.from(node.querySelectorAll(barSelector)).forEach(mount);
      }
    }
  });
  // 宿主可能在首帧之后才加载图标。
  const icons = new doc.defaultView.MutationObserver(() => {
    Array.from(chat.querySelectorAll(barSelector)).forEach(mount);
  });
  icons.observe(anchor, { childList: true, subtree: true });
  observer.observe(chat, { childList: true, subtree: true });
  Array.from(chat.querySelectorAll(barSelector)).forEach(mount);
  return () => {
    observer.disconnect();
    icons.disconnect();
    for (const button of Array.from(chat.querySelectorAll(pencilSelector))) {
      if (button.closest(chatSelector) === chat) button.remove();
    }
  };
}
