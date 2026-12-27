import type { PluginClientContext } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Platform, type TextProps, type ViewProps } from "react-native";
import { revealPathRpc, stripSelector, type OpenPathPolicy } from "../../shared/file-rpc";
import { getEnhancerPreferences, updateEnhancerPreferences } from "../preferences";
import {
  isExecutableOpenPath,
  isSafeOpenPath,
  normalizeOpenPath,
  requiresOpenConfirmation,
} from "../../shared/path-open-policy";
import { decodeLocalPath, normalizeFileUrl } from "./markdown/link-target";
import { radius } from "./theme-tokens";
import {
  canOpenInWorkspaceFilePanel,
  openInWorkspaceFilePanel,
  revealInWorkspaceFilesPanel,
  toWorkspaceRelativePath,
} from "./workspace-file-open";

const GAP = 8;
const ABSOLUTE_PATH = /^(?:[a-zA-Z]:[\\/]|[\\/])/;
const WINDOWS_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\)/;
const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PASEO_INTERNAL_ROUTE =
  /^\/(?:h\/|settings(?:\/|$|\?)|sessions(?:\/|$|\?)|login(?:\/|$|\?))/i;
const CHAT_MESSAGE_CONTAINER =
  '[data-testid="assistant-message"], [data-bcagent], [data-testid="agent-chat-scroll"]';

export type ModifierClickAction = "open" | "reveal";

export interface ModifierMouseEventLike {
  button?: number;
  metaKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

/**
 * Classifies a desktop left-click with macOS modifier keys:
 * - Command + Left-click -> "open" (open with system default app)
 * - Option + Command + Left-click -> "reveal" (open containing directory / Finder)
 * - Plain left-click or any other combination -> null (leave host behavior untouched)
 */
export function classifyModifierClick(event: ModifierMouseEventLike): ModifierClickAction | null {
  if ((event.button ?? 0) !== 0) return null;
  if (!event.metaKey || event.ctrlKey || event.shiftKey) return null;
  return event.altKey ? "reveal" : "open";
}

export interface RouteHostContext {
  serverId?: string;
  workspaceId?: string;
  agentId?: string;
}

/** Parses Paseo web/desktop route paths (`/h/<serverId>/workspace/<wid>` or `/agent/<aid>`). */
export function parseRouteHostContext(pathname: string): RouteHostContext | null {
  if (!pathname) return null;
  const hostMatch = /^\/h\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (!hostMatch) return null;
  const decode = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    try {
      const value = decodeURIComponent(raw);
      return value || undefined;
    } catch {
      return raw || undefined;
    }
  };
  const serverId = decode(hostMatch[1]);
  const rest = hostMatch[2] ?? "";
  const wsMatch = /(?:^|\/)workspace\/([^/?#]+)/.exec(rest);
  const agentMatch = /(?:^|\/)agent\/([^/?#]+)/.exec(rest);
  return {
    ...(serverId ? { serverId } : {}),
    ...(wsMatch ? { workspaceId: decode(wsMatch[1]) } : {}),
    ...(agentMatch ? { agentId: decode(agentMatch[1]) } : {}),
  };
}

function joinWithCwd(cwd: string, relPath: string): string {
  if (!cwd) return relPath;
  const sep = WINDOWS_PATH.test(cwd) && cwd.includes("\\") ? "\\" : "/";
  const base = cwd.replace(/[\\/]+$/, "");
  const cleanRel = relPath.replace(/^[\\/]+/, "");
  return normalizeOpenPath(`${base}${sep}${cleanRel}`);
}

function normalizeAnchorHrefToPath(
  rawHref: string,
  allowRelative: boolean,
): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("?") || trimmed.startsWith("//")) {
    return null;
  }
  if (/^file:\/\//i.test(trimmed)) {
    const decoded = normalizeFileUrl(trimmed);
    return decoded ? stripSelector(decoded) : null;
  }
  if (WINDOWS_PATH.test(trimmed)) {
    return stripSelector(decodeLocalPath(trimmed));
  }
  // Reject http:, https:, mailto:, paseo:, tel:, javascript:, data:, blob:, etc.
  if (URI_SCHEME.test(trimmed)) return null;
  if (trimmed.startsWith("/")) {
    if (PASEO_INTERNAL_ROUTE.test(trimmed)) return null;
    const decoded = stripSelector(decodeLocalPath(trimmed));
    return decoded.length > 1 ? decoded : null;
  }
  if (!allowRelative) return null;
  const decoded = stripSelector(decodeLocalPath(trimmed));
  return decoded || null;
}

export interface ExtractedDocumentLink {
  element: Element;
  path: string;
}

/**
 * Extracts a local document/file path from a clicked DOM target across:
 * - beautiful-chat MarkdownView links & inline paths (`[data-bcpath]`)
 * - Paseo native Markdown & genui TimelineTextItem / File (`a[href]`)
 * - paseo-chat-polish file chips (`[data-cp-file-src]`)
 *
 * Returns null for web URLs (`http:`, `https:`, `mailto:`, `paseo:`), hash
 * anchors, Paseo internal routes (`/h/...`, `/settings`), and non-link clicks.
 */
export function extractDocumentPathFromElement(target: Element | null): ExtractedDocumentLink | null {
  if (!target || typeof target.closest !== "function") return null;

  const marked = target.closest("[data-bcpath]");
  if (marked) {
    const raw = marked.getAttribute("data-bcpath")?.trim() ?? "";
    const decoded = /^file:\/\//i.test(raw) ? normalizeFileUrl(raw) : raw;
    const cleaned = decoded ? stripSelector(decoded) : "";
    if (cleaned) return { element: marked, path: cleaned };
  }

  const link = target.closest("a[href]") ?? target.closest("a");
  const cpChip =
    target.closest("[data-cp-file-src]") ??
    (link && typeof link.querySelector === "function" ? link.querySelector("[data-cp-file-src]") : null);
  const cpSrc = cpChip?.getAttribute("data-cp-file-src")?.trim() ?? "";

  if (link) {
    const href = link.getAttribute("href") ?? "";
    const isFileChip = Boolean(cpSrc);
    const inChat = Boolean(link.closest(CHAT_MESSAGE_CONTAINER));
    const isContentsLink = (link.getAttribute("style") ?? "").includes("contents");
    if (href) {
      const fromHref = normalizeAnchorHrefToPath(href, isFileChip || inChat || isContentsLink);
      if (fromHref) return { element: link, path: fromHref };
      // Explicit web/internal href (https://, /h/..., #...) must NOT fall back to textContent.
      if (URI_SCHEME.test(href.trim()) || PASEO_INTERNAL_ROUTE.test(href.trim()) || href.trim().startsWith("#")) {
        return null;
      }
    }
    if (cpSrc && !URI_SCHEME.test(cpSrc)) {
      const cleaned = stripSelector(decodeLocalPath(cpSrc));
      if (cleaned) return { element: link, path: cleaned };
    }
    if (inChat) {
      const title = link.getAttribute("title")?.trim() ?? "";
      const fromTitle = title ? normalizeAnchorHrefToPath(title, false) : null;
      if (fromTitle) return { element: link, path: fromTitle };
      const text = (link.textContent ?? "").trim();
      if (text && !/\s/.test(text)) {
        const fromText = normalizeAnchorHrefToPath(text, true);
        if (fromText && (fromText.includes("/") || fromText.includes("\\") || /\.[A-Za-z0-9]{1,10}$/.test(fromText))) {
          return { element: link, path: fromText };
        }
      }
    }
    return null;
  }

  if (cpChip && cpSrc && !URI_SCHEME.test(cpSrc)) {
    const cleaned = stripSelector(decodeLocalPath(cpSrc));
    if (cleaned) return { element: cpChip, path: cleaned };
  }

  const roleLink = target.closest('[role="link"]');
  if (roleLink && roleLink.closest(CHAT_MESSAGE_CONTAINER)) {
    const aria = roleLink.getAttribute("aria-label")?.trim() ?? "";
    const ariaMatch = /^(?:File link:|Open)\s+(.+)$/i.exec(aria);
    if (ariaMatch?.[1]) {
      const fromAria = normalizeAnchorHrefToPath(ariaMatch[1], true);
      if (fromAria) return { element: roleLink, path: fromAria };
    }
    const text = (roleLink.textContent ?? "").trim();
    if (text && !/\s/.test(text)) {
      const fromText = normalizeAnchorHrefToPath(text, true);
      if (fromText && (fromText.includes("/") || fromText.includes("\\") || /\.[A-Za-z0-9]{1,10}$/.test(fromText))) {
        return { element: roleLink, path: fromText };
      }
    }
  }

  return null;
}

interface ModClickHostEntry {
  client: PluginClientContext;
  serverId: string | null;
  label: string | null;
  /** true = confirmed local desktop host, false = confirmed remote, null = not yet observed */
  isLocal: boolean | null;
  serverIdReady?: Promise<void>;
  hide: () => void;
  showError: (message: string) => void;
  showOpenDialog: (policy: OpenPathPolicy, context: PathContext) => void;
  isDialogOpen: () => boolean;
  onEvent?: (event: MouseEvent) => void;
}

interface ModClickCoordinator {
  entries: Map<PluginClientContext, ModClickHostEntry>;
  localityByServerId: Map<string, boolean>;
  labelByServerId: Map<string, string>;
  handlerVersion?: number;
  listener: ((event: MouseEvent) => void) | null;
  onEvent: ((event: MouseEvent) => void) | null;
}

const MOD_CLICK_GLOBAL_KEY = "__beautifulChatPathModClickV2";
const MOD_CLICK_HANDLER_VERSION = 3;
export const PREFERRED_OPEN_HOST_STORAGE_KEY = "bc:preferred-open-host";

function getModClickCoordinator(): ModClickCoordinator {
  const g = globalThis as unknown as Record<string, ModClickCoordinator | undefined>;
  let coordinator = g[MOD_CLICK_GLOBAL_KEY];
  if (!coordinator) {
    coordinator = {
      entries: new Map(),
      localityByServerId: new Map(),
      labelByServerId: new Map(),
      listener: null,
      onEvent: null,
    };
    g[MOD_CLICK_GLOBAL_KEY] = coordinator;
  } else {
    if (!coordinator.localityByServerId) coordinator.localityByServerId = new Map();
    if (!coordinator.labelByServerId) coordinator.labelByServerId = new Map();
  }
  return coordinator;
}

/** Reads this device's remembered local open host serverId from localStorage. */
export function readPreferredOpenHost(): string | null {
  try {
    const raw =
      typeof window !== "undefined" && window.localStorage
        ? window.localStorage.getItem(PREFERRED_OPEN_HOST_STORAGE_KEY)
        : null;
    const trimmed = raw?.trim() ?? "";
    return trimmed || null;
  } catch {
    return null;
  }
}

/** Persists (or clears) this device's preferred local open host serverId in localStorage. */
export function writePreferredOpenHost(serverId: string | null): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    if (serverId && serverId.trim()) {
      window.localStorage.setItem(PREFERRED_OPEN_HOST_STORAGE_KEY, serverId.trim());
    } else {
      window.localStorage.removeItem(PREFERRED_OPEN_HOST_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / sandbox errors.
  }
}

/** Records whether a connected host's Paseo client is the local desktop daemon. */
export function markLocalPathHost(paseo: unknown, isLocal = true): void {
  if (!paseo) return;
  const coordinator = getModClickCoordinator();
  for (const entry of coordinator.entries.values()) {
    if (entry.client.paseo === paseo) {
      entry.isLocal = isLocal;
      if (entry.serverId) coordinator.localityByServerId.set(entry.serverId, isLocal);
    }
  }
}

const LOCAL_CONNECTION_TYPES = new Set(["directSocket", "directPipe", "local", "localIpc", "local_ipc"]);
const REMOTE_CONNECTION_TYPES = new Set(["relay", "remoteSsh", "routed"]);

/**
 * Records a host's human-readable label and (when available) infers locality
 * from Paseo's `useHosts()` `activeConnection.type`.
 * Race-safe: caches by `serverId` even if `hosts.list()` has not resolved yet.
 */
export function recordHostSummary(
  serverId: string | null | undefined,
  label: string | null | undefined,
  connectionType?: string | null | undefined,
): void {
  if (!serverId) return;
  const coordinator = getModClickCoordinator();
  if (label && label.trim()) {
    coordinator.labelByServerId.set(serverId, label.trim());
    for (const entry of coordinator.entries.values()) {
      if (entry.serverId === serverId) entry.label = label.trim();
    }
  }
  if (!connectionType) return;
  let isLocal: boolean | null = null;
  if (LOCAL_CONNECTION_TYPES.has(connectionType)) isLocal = true;
  else if (REMOTE_CONNECTION_TYPES.has(connectionType)) isLocal = false;
  if (isLocal === null) return;
  coordinator.localityByServerId.set(serverId, isLocal);
  for (const entry of coordinator.entries.values()) {
    if (entry.serverId === serverId && entry.isLocal !== true) {
      entry.isLocal = isLocal;
    }
  }
}

/**
 * Infers host locality from Paseo's `useHosts()` `activeConnection.type`.
 * Race-safe: caches by `serverId` even if `hosts.list()` has not resolved yet.
 */
export function markHostConnectionType(
  serverId: string | null | undefined,
  connectionType: string | null | undefined,
): void {
  recordHostSummary(serverId, undefined, connectionType);
}

interface MenuOpenRequest {
  path: string;
  x?: number;
  y?: number;
  target?: Element | null;
  cwd?: string | null;
}

interface PressEventLike {
  metaKey?: boolean;
  clientX?: number;
  clientY?: number;
  pageX?: number;
  pageY?: number;
  target?: unknown;
  currentTarget?: unknown;
  nativeEvent?: {
    metaKey?: boolean;
    clientX?: number;
    clientY?: number;
    pageX?: number;
    pageY?: number;
    target?: unknown;
  };
}

let activeMenuOpener: ((request: MenuOpenRequest) => boolean) | null = null;

function asElement(node: unknown): Element | null {
  if (!node || typeof node !== "object") return null;
  if (typeof Element !== "undefined" && node instanceof Element) return node;
  const candidate = node as { nodeType?: number; parentElement?: Element | null; closest?: unknown };
  if (candidate.nodeType === 1 && typeof candidate.closest === "function") {
    return candidate as unknown as Element;
  }
  if (candidate.parentElement && typeof candidate.parentElement.closest === "function") {
    return candidate.parentElement;
  }
  return null;
}

/**
 * Opens the installed web path menu at the pointer position for a local file
 * link. Returns false when no menu is installed (native iOS/Android, offline
 * showcase, or before setup) so callers can fall back to `onRevealFile`.
 */
export function openPathLinkMenu(
  path: string,
  event?: unknown,
  cwd?: string | null,
): boolean {
  if (Platform.OS !== "web" || !activeMenuOpener) return false;
  const press = event as PressEventLike | undefined;
  const native = press?.nativeEvent;
  // Command+Click and Option+Command+Click are handled by the capture-phase modifier listener.
  if (press?.metaKey || native?.metaKey) return true;
  const x =
    typeof native?.clientX === "number"
      ? native.clientX
      : typeof press?.clientX === "number"
        ? press.clientX
        : typeof native?.pageX === "number"
          ? native.pageX
          : typeof press?.pageX === "number"
            ? press.pageX
            : undefined;
  const y =
    typeof native?.clientY === "number"
      ? native.clientY
      : typeof press?.clientY === "number"
        ? press.clientY
        : typeof native?.pageY === "number"
          ? native.pageY
          : typeof press?.pageY === "number"
            ? press.pageY
            : undefined;
  const target =
    asElement(press?.currentTarget) ?? asElement(press?.target) ?? asElement(native?.target);
  return activeMenuOpener({ path, x, y, target, cwd });
}

/** Mark absolute paths in inline code for the web context menu. */
export function pathTargetProps(text: string): TextProps | null {
  return Platform.OS === "web" && ABSOLUTE_PATH.test(text)
    ? ({ dataSet: { bcpath: text } } as unknown as TextProps)
    : null;
}

/** Attach the agent folder and workspace id to path targets inside this renderer. */
export function pathContextProps(
  agentId: string,
  cwd: string | null | undefined,
  workspaceId?: string | null,
): ViewProps | null {
  return Platform.OS === "web"
    ? ({
        dataSet: {
          bcagent: agentId,
          bccwd: cwd ?? "",
          ...(workspaceId ? { bcworkspace: workspaceId } : {}),
        },
      } as unknown as ViewProps)
    : null;
}

interface PathContext {
  cwd: string;
  agentId?: string;
  workspaceId?: string;
}

/** Leave host routes to the host. Unix paths need a plugin marker or file URL. */
function filePathFromAnchor(href: string): string | null {
  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(href)) return href;
  return normalizeFileUrl(href);
}

const MENU_CSS = `
:host { all: initial; }
.menu, .dialog {
  box-sizing: border-box;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: ${radius.block}px;
  background: var(--bg);
  color: var(--fg);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38);
  font: 13px/18px "Segoe UI", system-ui, sans-serif;
}
.menu { display: flex; flex-direction: column; min-width: 190px; }
.item {
  appearance: none;
  margin: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  padding: 6px 10px;
  border-radius: ${radius.chip}px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}
.item:hover, .item:focus-visible { background: var(--hover); }
.item:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
.note { max-width: 420px; padding: 6px 10px; white-space: normal; overflow-wrap: anywhere; }
.chooser-title { max-width: 300px; padding: 6px 10px 2px; font-weight: 600; font-size: 13px; }
.chooser-sub { max-width: 300px; padding: 0 10px 6px; font-size: 11.5px; line-height: 16px; opacity: 0.72; white-space: normal; }
.divider { height: 1px; margin: 4px 6px; background: var(--border); }
.dialog { width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 32px); padding: 16px; }
.dialog::backdrop { background: rgba(0, 0, 0, 0.4); }
.title { margin: 0 0 12px; font-size: 15px; line-height: 20px; }
.path { margin: 0 0 12px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.warning { margin: 0 0 12px; font-weight: 600; }
.remember { display: flex; align-items: center; gap: 8px; }
.actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.actions .item { border: 1px solid var(--border); }
`;

/** Match the menu to the text under the pointer. */
function paletteFor(textColor: string): Record<string, string> {
  const [r = 0, g = 0, b = 0] = (textColor.match(/\d+(\.\d+)?/g) ?? []).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b > 128
    ? { bg: "#252526", fg: "#e8e8e8", border: "rgba(255,255,255,0.12)", hover: "rgba(255,255,255,0.09)" }
    : { bg: "#ffffff", fg: "#1f1f1f", border: "rgba(0,0,0,0.12)", hover: "rgba(0,0,0,0.06)" };
}

/** The shadow root keeps host CSS out of the menu and confirmation dialog. */
export function installPathLinkMenu(client: PluginClientContext): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};

  const host = document.createElement("div");
  // Host rules can match a bare div. These placement values must take priority.
  for (const [property, value] of <Array<[string, string]>>[
    ["position", "fixed"],
    ["z-index", "2147483000"],
    ["display", "none"],
    ["margin", "0"],
    ["padding", "0"],
  ]) {
    host.style.setProperty(property, value, "important");
  }
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = MENU_CSS;
  const menu = document.createElement("div");
  menu.className = "menu";
  menu.setAttribute("role", "menu");
  const dialog = document.createElement("dialog");
  dialog.className = "dialog";
  dialog.setAttribute("aria-labelledby", "open-path-title");
  dialog.setAttribute("aria-describedby", "open-path-target");
  shadow.append(style, menu, dialog);
  document.body.appendChild(host);

  let errorTimer = 0;
  let disposed = false;
  const hide = () => {
    window.clearTimeout(errorTimer);
    if (dialog.open) dialog.close();
    host.style.setProperty("display", "none", "important");
  };

  const buttonFor = (label: string, run: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "item";
    button.textContent = label;
    button.addEventListener("click", (event) => {
      // Do not carry a double-click from the menu into the confirmation.
      if (event.detail > 1) return;
      hide();
      run();
    });
    return button;
  };
  const addItem = (label: string, run: () => void) => {
    const button = buttonFor(label, run);
    button.setAttribute("role", "menuitem");
    menu.appendChild(button);
  };

  const showError = (message: string) => {
    if (disposed) return;
    hide();
    const note = document.createElement("div");
    note.className = "note";
    note.setAttribute("role", "alert");
    note.textContent = message;
    menu.replaceChildren(note);
    menu.style.display = "flex";
    host.style.setProperty("display", "block", "important");
    errorTimer = window.setTimeout(hide, 5000);
  };

  const shell = (path: string, context: PathContext, open: boolean, confirmed?: true) => {
    client
      .rpc(revealPathRpc, { ...context, path, open, ...(confirmed ? { confirmed } : {}) })
      .then((result) => {
        if (result.error) showError(`Could not ${open ? "open" : "show"} ${path}: ${result.error}`);
      })
      .catch((error: unknown) => showError(`Could not ${open ? "open" : "show"} ${path}: ${String(error)}`));
  };

  const showOpenDialog = (policy: OpenPathPolicy, context: PathContext) => {
    const path = policy.path;
    const risky = policy.risky || !isSafeOpenPath(path);
    const alwaysAsk = requiresOpenConfirmation({ ...policy, risky });
    if (!alwaysAsk && !getEnhancerPreferences().confirmOpenPath) {
      shell(path, context, true);
      return;
    }

    dialog.replaceChildren();
    const title = document.createElement("h2");
    title.id = "open-path-title";
    title.className = "title";
    title.textContent = "Open in Default App?";
    const target = document.createElement("p");
    target.id = "open-path-target";
    target.className = "path";
    target.dir = "ltr";
    target.textContent = path;
    const location = document.createElement("p");
    location.id = "open-path-location";
    location.className = "path";
    location.textContent = "The file opens on the computer that runs the Paseo daemon.";
    dialog.append(title, target, location);
    dialog.setAttribute("aria-describedby", "open-path-target open-path-location");

    const remember = document.createElement("input");
    remember.type = "checkbox";
    if (alwaysAsk) {
      const warning = document.createElement("p");
      warning.id = "open-path-warning";
      warning.className = "warning";
      const warnings: string[] = [];
      if (risky) warnings.push("This file can run code. Open it only if you trust it.");
      if (policy.outsideWorkingFolder === true) warnings.push("This path is outside the working folder.");
      if (policy.outsideWorkingFolder === null) warnings.push("The agent's working folder is unknown. Every open requires confirmation.");
      warning.textContent = warnings.join(" ");
      dialog.appendChild(warning);
      dialog.setAttribute("aria-describedby", "open-path-target open-path-location open-path-warning");
    } else {
      const label = document.createElement("label");
      label.className = "remember";
      label.append(remember, "Don't ask again");
      dialog.appendChild(label);
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    const cancel = buttonFor("Cancel", () => {});
    cancel.autofocus = true;
    actions.append(cancel, buttonFor("Open", () => {
      if (!alwaysAsk && remember.checked) updateEnhancerPreferences({ confirmOpenPath: false });
      shell(path, context, true, alwaysAsk ? true : undefined);
    }));
    dialog.appendChild(actions);
    menu.style.display = "none";
    host.style.setProperty("display", "block", "important");
    dialog.showModal();
    cancel.focus();
  };

  const confirmOpen = (requested: string, context: PathContext) => {
    const path = normalizeOpenPath(requested);
    client.rpc(revealPathRpc, { ...context, path, check: true })
      .then((result) => {
        if (disposed) return;
        if (result.error) showError(`Could not open ${path}: ${result.error}`);
        else if (result.policy) showOpenDialog(result.policy, context);
      })
      .catch((error: unknown) => showError(`Could not open ${path}: ${String(error)}`));
  };

  const showMenu = (
    path: string,
    context: PathContext,
    x: number,
    y: number,
    anchor: Element | null,
  ) => {
    // Read now. A menu press can collapse the text selection.
    const selected = document.getSelection?.()?.toString() ?? "";

    menu.replaceChildren();
    menu.style.display = "flex";
    const canOpenInApp = Boolean(context.workspaceId && canOpenInWorkspaceFilePanel(client));
    if (canOpenInApp && (ABSOLUTE_PATH.test(path) || context.cwd)) {
      addItem("Open in Paseo", () => {
        if (!openInWorkspaceFilePanel(context.workspaceId, path, context.cwd, client)) {
          showError(`Could not open ${path} in Paseo.`);
        }
      });
      if (toWorkspaceRelativePath(path, context.cwd)) {
        addItem("Reveal in Explorer", () => {
          if (!revealInWorkspaceFilesPanel(context.workspaceId, path, context.cwd, client)) {
            showError(`Could not reveal ${path} in Explorer.`);
          }
        });
      }
    }
    if (selected) addItem("Copy Selection", () => void copyText(selected));
    addItem("Copy Path", () => void copyText(path));
    // Without an agent folder, relative paths remain copy-only.
    if (ABSOLUTE_PATH.test(path) || context.cwd) {
      addItem("Open in Default App", () => confirmOpen(path, context));
      addItem("Show in File Manager", () => shell(path, context, false));
      if (coordinator.entries.size > 1) {
        const savedId = readPreferredOpenHost();
        const savedLabel = savedId
          ? (coordinator.labelByServerId.get(savedId) ??
            [...coordinator.entries.values()].find((e) => e.serverId === savedId)?.label ??
            savedId)
          : "未设置";
        const sep = document.createElement("div");
        sep.className = "divider";
        menu.appendChild(sep);
        addItem(`本地打开主机: ${savedLabel}…`, () => {
          showLocalHostChooser(x, y, anchor, hostEntry, (chosen) => {
            if (chosen.serverId) writePreferredOpenHost(chosen.serverId);
          });
        });
      }
    }

    const paletteSource = anchor ?? document.body;
    const textColor =
      typeof getComputedStyle === "function" && paletteSource
        ? getComputedStyle(paletteSource).color
        : "";
    for (const [name, value] of Object.entries(paletteFor(textColor))) {
      menu.style.setProperty(`--${name}`, value);
      dialog.style.setProperty(`--${name}`, value);
    }
    host.style.setProperty("display", "block", "important");
    const left = Math.min(x, window.innerWidth - menu.offsetWidth - GAP);
    const top = Math.min(y, window.innerHeight - menu.offsetHeight - GAP);
    host.style.setProperty("left", `${Math.max(GAP, left)}px`, "important");
    host.style.setProperty("top", `${Math.max(GAP, top)}px`, "important");
  };

  const hostDisplayLabel = (entry: ModClickHostEntry): string =>
    (entry.serverId && coordinator.labelByServerId.get(entry.serverId)) ||
    entry.label ||
    entry.serverId ||
    "Unknown Host";

  const showLocalHostChooser = (
    x: number,
    y: number,
    anchor: Element | null,
    owner: ModClickHostEntry | null,
    onPick: (chosen: ModClickHostEntry) => void,
  ) => {
    if (disposed) return;
    hide();
    menu.replaceChildren();
    menu.style.display = "flex";

    const title = document.createElement("div");
    title.className = "chooser-title";
    title.textContent = "选择当前电脑（仅需选一次）";
    const sub = document.createElement("div");
    sub.className = "chooser-sub";
    sub.textContent = "之后 ⌘+点击 / ⌥+⌘+点击 会直接在这台电脑打开同步文件";
    menu.append(title, sub);

    const savedId = readPreferredOpenHost();
    const candidates = [...coordinator.entries.values()].filter((e) => Boolean(e.serverId));
    for (const candidate of candidates) {
      const tags: string[] = [];
      if (candidate === owner) tags.push("当前会话");
      if (savedId && candidate.serverId === savedId) tags.push("当前已选");
      const suffix = tags.length > 0 ? ` (${tags.join(" · ")})` : "";
      const btn = buttonFor(`${hostDisplayLabel(candidate)}${suffix}`, () => onPick(candidate));
      btn.setAttribute("role", "menuitem");
      if (candidate.serverId) btn.setAttribute("data-bc-host-choice", candidate.serverId);
      menu.appendChild(btn);
    }

    const paletteSource = anchor ?? document.body;
    const textColor =
      typeof getComputedStyle === "function" && paletteSource
        ? getComputedStyle(paletteSource).color
        : "";
    for (const [name, value] of Object.entries(paletteFor(textColor))) {
      menu.style.setProperty(`--${name}`, value);
      dialog.style.setProperty(`--${name}`, value);
    }
    host.style.setProperty("display", "block", "important");
    const left = Math.min(x, window.innerWidth - menu.offsetWidth - GAP);
    const top = Math.min(y, window.innerHeight - menu.offsetHeight - GAP);
    host.style.setProperty("left", `${Math.max(GAP, left)}px`, "important");
    host.style.setProperty("top", `${Math.max(GAP, top)}px`, "important");
  };

  const openForPress = (request: MenuOpenRequest): boolean => {
    if (disposed) return false;
    if (dialog.open) return true;
    const selection = document.getSelection?.();
    // Do not hijack a drag-selection that finishes over a link.
    if (selection && !selection.isCollapsed && selection.toString()) return true;
    hide();
    const anchor = request.target?.closest?.("[data-bcpath]") ?? request.target ?? null;
    const surface = request.target?.closest?.("[data-bcagent]");
    const context: PathContext = {
      cwd: surface?.getAttribute("data-bccwd") ?? request.cwd ?? "",
      agentId: surface?.getAttribute("data-bcagent") ?? undefined,
      workspaceId: surface?.getAttribute("data-bcworkspace") || undefined,
    };
    let x = request.x;
    let y = request.y;
    if (
      (x === undefined || y === undefined || (x === 0 && y === 0)) &&
      typeof anchor?.getBoundingClientRect === "function"
    ) {
      const rect = anchor.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom + 4;
    }
    showMenu(request.path, context, x ?? GAP, y ?? GAP, anchor);
    return true;
  };
  activeMenuOpener = openForPress;

  const onContextMenu = (event: MouseEvent) => {
    if (dialog.open) {
      event.preventDefault();
      return;
    }
    hide();
    const target = event.target as Element | null;
    const marked = target?.closest?.("[data-bcpath]");
    const link = marked ?? target?.closest?.("a[href]");
    const requested = marked?.getAttribute("data-bcpath");
    const path = requested && !/^file:\/\//i.test(requested)
      ? requested : filePathFromAnchor(requested ?? link?.getAttribute("href") ?? "");
    if (!link || !path) return;
    const surface = target?.closest?.("[data-bcagent]");
    const context: PathContext = {
      cwd: surface?.getAttribute("data-bccwd") ?? "",
      agentId: surface?.getAttribute("data-bcagent") ?? undefined,
      workspaceId: surface?.getAttribute("data-bcworkspace") || undefined,
    };

    event.preventDefault();
    event.stopPropagation();
    showMenu(path, context, event.clientX, event.clientY, link);
  };

  const onPointerDown = (event: MouseEvent) => {
    if (!dialog.open && !event.composedPath().includes(host)) hide();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || host.style.getPropertyValue("display") === "none") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    hide();
  };
  const hideMenu = () => {
    if (!dialog.open) hide();
  };
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    hide();
  });

  const coordinator = getModClickCoordinator();
  const hostEntry: ModClickHostEntry = {
    client,
    serverId: null,
    label: null,
    isLocal: null,
    hide,
    showError,
    showOpenDialog,
    isDialogOpen: () => dialog.open,
  };
  coordinator.entries.set(client, hostEntry);

  hostEntry.serverIdReady = Promise.resolve(client.paseo?.hosts?.list?.())
    .then((dir) => {
      const id = dir?.self?.serverId;
      const selfLabel = (dir?.self as { label?: string } | undefined)?.label;
      if (typeof id === "string" && id) {
        hostEntry.serverId = id;
        if (typeof selfLabel === "string" && selfLabel.trim()) {
          hostEntry.label = selfLabel.trim();
          if (!coordinator.labelByServerId.has(id)) {
            coordinator.labelByServerId.set(id, selfLabel.trim());
          }
        }
        const known = coordinator.localityByServerId.get(id);
        if (known !== undefined && hostEntry.isLocal === null) {
          hostEntry.isLocal = known;
        }
      }
    })
    .catch(() => {});

  const pickOwner = (route: RouteHostContext | null): ModClickHostEntry | null => {
    if (route?.serverId) {
      for (const entry of coordinator.entries.values()) {
        if (entry.serverId === route.serverId) return entry;
      }
    }
    for (const entry of coordinator.entries.values()) {
      if (entry.isLocal === true) return entry;
    }
    return coordinator.entries.values().next().value ?? null;
  };

  const resolveRelativeCwd = async (
    owner: ModClickHostEntry,
    context: PathContext,
  ): Promise<string> => {
    if (context.cwd) return context.cwd;
    if (context.agentId) {
      try {
        const snapshot = await owner.client.paseo.agents.ref(context.agentId).refresh();
        if (snapshot?.agent?.cwd) return snapshot.agent.cwd;
      } catch {
        // Fall through to workspace lookup.
      }
    }
    if (context.workspaceId) {
      try {
        const wsRef = owner.client.paseo.workspaces.ref(context.workspaceId);
        if (wsRef.directory) return wsRef.directory;
        const ws = await wsRef.refresh();
        if (ws?.workspaceDirectory) return ws.workspaceDirectory;
      } catch {
        // Leave cwd empty; server will report an error if still unresolved.
      }
    }
    return "";
  };

  const findPreferredLocalHost = (owner: ModClickHostEntry): ModClickHostEntry | null => {
    for (const entry of coordinator.entries.values()) {
      if (entry.isLocal === true) return entry;
    }
    const savedId = readPreferredOpenHost();
    if (savedId) {
      for (const entry of coordinator.entries.values()) {
        if (entry.serverId === savedId) return entry;
      }
    }
    if (owner.isLocal === false) {
      const unknownSiblings = [...coordinator.entries.values()].filter(
        (entry) => entry !== owner && entry.isLocal === null,
      );
      if (unknownSiblings.length === 1) {
        return unknownSiblings[0] ?? null;
      }
    }
    return null;
  };

  const executeModifierAction = async (
    mode: ModifierClickAction,
    owner: ModClickHostEntry,
    localHost: ModClickHostEntry | null,
    context: PathContext,
    resolvedPath: string,
  ) => {
    // Prefer opening on the local desktop machine when viewing a remote host's
    // session and the same path exists locally (e.g. Nutstore-synced workspace).
    let executor = owner;
    let execContext: PathContext = context;
    let execPath = resolvedPath;
    let cachedPolicy: OpenPathPolicy | null = null;

    if (localHost && localHost !== owner && ABSOLUTE_PATH.test(resolvedPath)) {
      try {
        const probe = await localHost.client.rpc(revealPathRpc, {
          cwd: "",
          path: resolvedPath,
          check: true,
        });
        if (!probe.error && probe.policy) {
          executor = localHost;
          execContext = { cwd: "" };
          execPath = mode === "reveal" ? resolvedPath : probe.policy.path;
          cachedPolicy = probe.policy;
        }
      } catch {
        // Local probe failed; fall back to the session's owning host.
      }
    }

    if (mode === "reveal") {
      try {
        const result = await executor.client.rpc(revealPathRpc, {
          ...execContext,
          path: execPath,
          open: false,
        });
        if (result.error) executor.showError(`Could not show ${execPath}: ${result.error}`);
      } catch (error: unknown) {
        executor.showError(`Could not show ${execPath}: ${String(error)}`);
      }
      return;
    }

    // mode === "open": inspect target (resolves symlinks cleanly to realpath),
    // then open documents directly in default app and prompt only for executables.
    try {
      let policy = cachedPolicy;
      if (!policy) {
        const checkResult = await executor.client.rpc(revealPathRpc, {
          ...execContext,
          path: execPath,
          check: true,
        });
        if (checkResult.error || !checkResult.policy) {
          executor.showError(`Could not open ${execPath}: ${checkResult.error ?? "Unavailable"}`);
          return;
        }
        policy = checkResult.policy;
      }
      if (isExecutableOpenPath(policy.path)) {
        executor.showOpenDialog(policy, execContext);
        return;
      }
      const openResult = await executor.client.rpc(revealPathRpc, {
        ...execContext,
        path: policy.path,
        open: true,
        confirmed: true,
      });
      if (openResult.error) executor.showError(`Could not open ${policy.path}: ${openResult.error}`);
    } catch (error: unknown) {
      executor.showError(`Could not open ${execPath}: ${String(error)}`);
    }
  };

  const dispatchModifierClick = async (
    mode: ModifierClickAction,
    extracted: ExtractedDocumentLink,
    clickPoint: { x: number; y: number },
  ) => {
    const pending = [...coordinator.entries.values()]
      .map((entry) => entry.serverIdReady)
      .filter((p): p is Promise<void> => Boolean(p));
    if (pending.length > 0) await Promise.allSettled(pending);

    const surface = extracted.element.closest?.("[data-bcagent]");
    const route = parseRouteHostContext(
      typeof window !== "undefined" ? window.location?.pathname ?? "" : "",
    );
    const owner = pickOwner(route);
    if (!owner) return;

    const context: PathContext = {
      cwd: surface?.getAttribute("data-bccwd") ?? "",
      agentId: surface?.getAttribute("data-bcagent") || route?.agentId || undefined,
      workspaceId: surface?.getAttribute("data-bcworkspace") || route?.workspaceId || undefined,
    };

    let resolvedPath = extracted.path;
    if (!ABSOLUTE_PATH.test(resolvedPath)) {
      const cwd = await resolveRelativeCwd(owner, context);
      if (cwd) {
        context.cwd = cwd;
        resolvedPath = joinWithCwd(cwd, resolvedPath);
      }
    } else {
      resolvedPath = normalizeOpenPath(resolvedPath);
    }

    let localHost: ModClickHostEntry | null = null;
    if (ABSOLUTE_PATH.test(resolvedPath) && coordinator.entries.size > 1) {
      localHost = findPreferredLocalHost(owner);
      const identifiedHosts = [...coordinator.entries.values()].filter((e) => Boolean(e.serverId));
      if (!localHost && identifiedHosts.length > 1) {
        showLocalHostChooser(clickPoint.x, clickPoint.y, extracted.element, owner, (chosen) => {
          if (chosen.serverId) writePreferredOpenHost(chosen.serverId);
          void executeModifierAction(mode, owner, chosen, context, resolvedPath);
        });
        return;
      }
    }

    await executeModifierAction(mode, owner, localHost, context, resolvedPath);
  };

  const handleClickEvent = (event: MouseEvent) => {
    const mode = classifyModifierClick(event);
    if (!mode) return;
    for (const entry of coordinator.entries.values()) {
      if (entry.isDialogOpen()) return;
    }
    const pathNodes = typeof event.composedPath === "function" ? event.composedPath() : [];
    const targetEl =
      pathNodes.map(asElement).find((node): node is Element => node !== null) ??
      asElement(event.target);
    const extracted = extractDocumentPathFromElement(targetEl);
    if (!extracted) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    for (const entry of coordinator.entries.values()) entry.hide();
    void dispatchModifierClick(mode, extracted, {
      x: typeof event.clientX === "number" ? event.clientX : GAP,
      y: typeof event.clientY === "number" ? event.clientY : GAP,
    });
  };
  hostEntry.onEvent = handleClickEvent;

  // Always point the single window-capture listener to the newest bundle's handler.
  if (!coordinator.handlerVersion || coordinator.handlerVersion <= MOD_CLICK_HANDLER_VERSION) {
    coordinator.onEvent = handleClickEvent;
    coordinator.handlerVersion = MOD_CLICK_HANDLER_VERSION;
  }
  if (!coordinator.listener) {
    coordinator.listener = (event: MouseEvent) => {
      coordinator.onEvent?.(event);
    };
    window.addEventListener("click", coordinator.listener, true);
  }

  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("mousedown", onPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  // A stream can scroll the chat. Only a user wheel action closes the menu.
  document.addEventListener("wheel", hideMenu, true);
  window.addEventListener("blur", hide);
  window.addEventListener("resize", hideMenu);
  return () => {
    disposed = true;
    coordinator.entries.delete(client);
    if (coordinator.entries.size === 0 && coordinator.listener) {
      window.removeEventListener("click", coordinator.listener, true);
      coordinator.listener = null;
      coordinator.onEvent = null;
      coordinator.handlerVersion = undefined;
    } else if (coordinator.onEvent === handleClickEvent) {
      const next = [...coordinator.entries.values()].find((e) => typeof e.onEvent === "function");
      coordinator.onEvent = next?.onEvent ?? null;
    }
    if (activeMenuOpener === openForPress) activeMenuOpener = null;
    hide();
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("mousedown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("wheel", hideMenu, true);
    window.removeEventListener("blur", hide);
    window.removeEventListener("resize", hideMenu);
    host.remove();
  };
}
