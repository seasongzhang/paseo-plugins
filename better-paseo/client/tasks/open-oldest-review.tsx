import type { PaseoApi } from "@getpaseo/client";
import * as pluginClient from "@getpaseo/plugin/client";
import { usePaseo, type PluginClientContext, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { subscribeEnhancerPreferences } from "../preferences";
import { subscribeHostLanguage } from "../i18n/host-language";
import {
  cancelPendingPromptScroll,
  captureChatDomSnapshot,
  currentRouteAgent,
  normalizePromptSnippet,
  scheduleScrollToLastUserPrompt,
  showWebFallbackToast,
  type LastUserPromptTarget,
} from "../web";
import { useConfiguredHosts, type ConfiguredHost } from "./board/all-hosts";
import { subscribeTasksEnabled, tasksEnabled } from "./board/enabled";
import { encodeBoardParams, lastBoardParams, requestBoardOpen } from "./board/params";
import { ensureTaskReviewSnapshot, markRemoteTasksApi, openedTask } from "./data";
import { remoteApi } from "./data/remote-api";
import { onTasksLanguageChange, resolveTasksLanguage, type TasksLanguage } from "./i18n";
import { opensInPaseo, type TaskCard, type TaskHost } from "./model";

/** Mirrors `TASKS_SCREEN_ID` in `contribute.tsx` without creating a circular import. */
const SCREEN_ID = "tasks";

export const OPEN_OLDEST_REVIEW_ACTION_ID = "tasks.open-oldest-review";
export const OPEN_OLDEST_REVIEW_COMMAND_ID = "open-oldest-review";
export const OPEN_OLDEST_REVIEW_COMBO = "Mod+Shift+U";
export const REVIEW_BOARD_SCOPE = "tasks.review-screen";

const KEYWORDS = [
  "review",
  "unread",
  "oldest",
  "earliest",
  "next",
  "tasks",
  "待查看",
  "最早",
  "未读",
  "下一个",
  "打开",
];

const STRINGS: Readonly<Record<TasksLanguage, { title: string; empty: string; unavailable: string }>> = {
  zh: {
    title: "打开最早待查看会话",
    empty: "没有待查看的会话",
    unavailable: "无法打开任务：当前客户端不支持导航",
  },
  en: {
    title: "Open earliest review task",
    empty: "No tasks to review",
    unavailable: "Cannot open task: navigation is unavailable in this client",
  },
};

export interface VisitedReviewEntry {
  signature: string;
  openedAt: number;
}

interface ToastApi {
  show(message: string): void;
  error(message: string): void;
}

interface SharedRuntime {
  visited: Map<string, VisitedReviewEntry>;
  toast: ToastApi | null;
  configuredHosts: readonly ConfiguredHost[];
  running: boolean;
}

/** Shared across per-host client bundles so rapid sweeps remember opened cards across hosts. */
function sharedRuntime(): SharedRuntime {
  const holder = globalThis as typeof globalThis & { __betterPaseoOldestReviewV1?: SharedRuntime };
  return (holder.__betterPaseoOldestReviewV1 ??= {
    visited: new Map(),
    toast: null,
    configuredHosts: [],
    running: false,
  });
}

let ownHostInfo: { id: string; label: string } | null = null;

let registered = false;
const readinessListeners = new Set<() => void>();

function subscribeReadiness(listener: () => void): () => void {
  readinessListeners.add(listener);
  return () => {
    readinessListeners.delete(listener);
  };
}

function setRegistered(next: boolean): void {
  if (registered === next) return;
  registered = next;
  for (const listener of [...readinessListeners]) listener();
}

export function useReviewShortcutReady(): boolean {
  return useSyncExternalStore(subscribeReadiness, () => registered, () => false);
}

interface ActionHooks {
  useActionScope(name: string, options: { active: boolean }): object | null;
  useActionHandler(id: string, handler: () => void | { handled: false }, options?: { scope?: object | null }): void;
}

function getActionHooks(): ActionHooks | null {
  try {
    const mod = pluginClient as unknown as Record<string, unknown>;
    if (typeof mod.useActionScope === "function" && typeof mod.useActionHandler === "function") {
      return mod as unknown as ActionHooks;
    }
  } catch {
    // Older host or test mock without action hooks.
  }
  return null;
}

function getPaseoClientFn(): ((serverId: string) => PaseoApi) | undefined {
  try {
    const value = (pluginClient as unknown as Record<string, unknown>).getPaseoClient;
    return typeof value === "function" ? (value as (serverId: string) => PaseoApi) : undefined;
  } catch {
    return undefined;
  }
}

function parseTimestamp(iso: string | null | undefined, missing = Number.POSITIVE_INFINITY): number {
  if (!iso) return missing;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : missing;
}

export function reviewCardTimestamp(card: TaskCard): number {
  return parseTimestamp(card.timing.attentionAt ?? card.timing.updatedAt);
}

export function reviewCardSignature(card: TaskCard): string {
  return `${card.timing.attentionAt ?? ""}|${card.timing.updatedAt}|${card.status}`;
}

export function reviewCardGlobalKey(card: TaskCard, ownHostId: string): string {
  const serverId = card.host && !card.host.local ? card.host.id : ownHostId;
  return `${serverId}\u0000${card.id}`;
}

export interface ReviewHostPart {
  host: TaskHost;
  cards: readonly TaskCard[];
  knownIds: ReadonlySet<string>;
}

/**
 * Merge review candidates across online hosts using the same host-ownership
 * precedence as `mergeCountSubset` (own host first, then remotes).
 */
export function collectHostReviewCards(parts: readonly ReviewHostPart[]): TaskCard[] {
  const ownerById = new Map<string, ReviewHostPart>();
  for (const part of parts) {
    for (const id of part.knownIds) {
      if (!ownerById.has(id)) ownerById.set(id, part);
    }
    for (const card of part.cards) {
      if (!ownerById.has(card.id)) ownerById.set(card.id, part);
    }
  }
  const result: TaskCard[] = [];
  for (const part of parts) {
    if (!part.host.online) continue;
    for (const card of part.cards) {
      if (ownerById.get(card.id) !== part) continue;
      if (card.subagent || card.lane !== "review" || !opensInPaseo(card)) continue;
      result.push(card.host ? card : { ...card, host: part.host });
    }
  }
  return result;
}

export interface PickOldestReviewOptions {
  visited?: Map<string, VisitedReviewEntry>;
  currentAgent?: { serverId: string; agentId: string } | null;
}

/**
 * Pick the earliest openable review card, pruning stale `visited` entries and
 * skipping cards currently focused or already opened with the same signature.
 */
export function pickOldestReviewCard(
  cards: readonly TaskCard[],
  ownHostId: string,
  options: PickOldestReviewOptions = {},
): TaskCard | null {
  const eligible: TaskCard[] = [];
  const eligibleSignatures = new Map<string, string>();
  for (const card of cards) {
    if (card.subagent || card.lane !== "review" || !opensInPaseo(card) || card.host?.online === false) continue;
    const key = reviewCardGlobalKey(card, ownHostId);
    eligibleSignatures.set(key, reviewCardSignature(card));
    eligible.push(card);
  }

  const visited = options.visited;
  if (visited) {
    for (const [key, entry] of [...visited]) {
      const currentSig = eligibleSignatures.get(key);
      if (currentSig === undefined || currentSig !== entry.signature) {
        visited.delete(key);
      }
    }
  }

  const current = options.currentAgent ?? null;
  const remaining = eligible.filter((card) => {
    const serverId = card.host && !card.host.local ? card.host.id : ownHostId;
    if (current && current.serverId === serverId && current.agentId === card.id) return false;
    const key = reviewCardGlobalKey(card, ownHostId);
    if (visited) {
      const seen = visited.get(key);
      if (seen && seen.signature === reviewCardSignature(card)) return false;
    }
    return true;
  });

  if (remaining.length === 0) return null;
  remaining.sort((left, right) => {
    const byTime = reviewCardTimestamp(left) - reviewCardTimestamp(right);
    if (byTime !== 0) return byTime;
    const byCreated = parseTimestamp(left.timing.createdAt) - parseTimestamp(right.timing.createdAt);
    if (byCreated !== 0) return byCreated;
    return left.id.localeCompare(right.id);
  });
  return remaining[0] ?? null;
}

export function recordShortcutOpened(card: TaskCard, ownHostId: string, now = Date.now()): void {
  sharedRuntime().visited.set(reviewCardGlobalKey(card, ownHostId), {
    signature: reviewCardSignature(card),
    openedAt: now,
  });
}

export interface TimelinePromptEntry {
  seq?: number;
  seqStart?: number;
  item?: {
    type?: string;
    clientMessageId?: string;
    messageId?: string;
    text?: string;
  };
}

const MAX_PROMPT_BACKWARD_PAGES = 4;

/** Find the most recent `user_message` in a chronologically ordered slice of timeline entries. */
export function extractLastUserPromptFromEntries(
  entries: readonly TimelinePromptEntry[],
): LastUserPromptTarget | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const item = entry?.item;
    if (!item || item.type !== "user_message") continue;
    const messageIds: string[] = [];
    for (const candidate of [item.clientMessageId, item.messageId]) {
      if (typeof candidate === "string" && candidate.length > 0 && !messageIds.includes(candidate)) {
        messageIds.push(candidate);
      }
    }
    const seq = typeof entry?.seq === "number"
      ? entry.seq
      : typeof entry?.seqStart === "number"
        ? entry.seqStart
        : null;
    const textSnippet = normalizePromptSnippet(typeof item.text === "string" ? item.text : "").slice(0, 120);
    return { messageIds, seq, textSnippet };
  }
  return null;
}

/** Read the last user prompt metadata from an agent's timeline without blocking navigation on errors. */
export async function readLastUserPrompt(
  api: PaseoApi,
  agentId: string,
): Promise<LastUserPromptTarget | null> {
  try {
    const timeline = api.agents?.ref?.(agentId)?.timeline;
    if (!timeline || typeof timeline.refetch !== "function") return null;
    let page = await timeline.refetch({
      direction: "tail",
      projection: "projected",
      limit: 60,
    });
    if (page.error) return null;
    const hit = extractLastUserPromptFromEntries(page.entries);
    if (hit) return hit;

    for (let i = 0; i < MAX_PROMPT_BACKWARD_PAGES && page.hasOlder && page.startCursor; i++) {
      page = await timeline.refetch({
        direction: "before",
        cursor: page.startCursor,
        projection: "projected",
        limit: 150,
      });
      if (page.error || page.reset) break;
      const earlier = extractLastUserPromptFromEntries(page.entries);
      if (earlier) return earlier;
    }
    return null;
  } catch {
    return null;
  }
}

/** Tests only. */
export function resetOldestReviewStateForTests(): void {
  cancelPendingPromptScroll();
  const shared = sharedRuntime();
  shared.visited.clear();
  shared.toast = null;
  shared.configuredHosts = [];
  shared.running = false;
  ownHostInfo = null;
  setRegistered(false);
}

export interface TriggerOldestReviewOptions {
  ownApi: PaseoApi;
  ownHost: { id: string; label: string };
  configuredHosts?: readonly ConfiguredHost[];
  openDirect?: (agentId: string, serverId?: string, onOpened?: () => void) => void;
  openViaBoard?: (agentId: string, serverId?: string, onOpened?: () => void) => void;
  notifyEmpty: (message: string) => void;
}

export async function triggerOpenOldestReview(options: TriggerOldestReviewOptions): Promise<TaskCard | null> {
  const shared = sharedRuntime();
  if (shared.running) return null;
  shared.running = true;
  try {
    const language = resolveTasksLanguage();
    const strings = STRINGS[language];
    const configured = options.configuredHosts ?? shared.configuredHosts;
    const ownSummary = configured.find((item) => item.serverId === options.ownHost.id);
    const ownOnline = ownSummary?.status === undefined || ownSummary.status === "online";
    const ownTaskHost: TaskHost = {
      id: options.ownHost.id,
      label: options.ownHost.label,
      local: true,
      online: ownOnline,
    };

    const queries: Array<{ host: TaskHost; api: PaseoApi }> = [];
    const apiByHostId = new Map<string, PaseoApi>();
    if (ownOnline) {
      queries.push({ host: ownTaskHost, api: options.ownApi });
      apiByHostId.set(options.ownHost.id, options.ownApi);
    }
    const getClient = getPaseoClientFn();
    if (getClient) {
      for (const remote of configured) {
        if (remote.serverId === options.ownHost.id || remote.status !== "online") continue;
        try {
          const raw = getClient(remote.serverId);
          const api = remoteApi(raw);
          markRemoteTasksApi(api);
          queries.push({
            host: {
              id: remote.serverId,
              label: remote.label || remote.serverId,
              local: false,
              online: true,
            },
            api,
          });
          apiByHostId.set(remote.serverId, api);
        } catch {
          // Remote host disconnected before borrowing.
        }
      }
    }

    const parts = await Promise.all(
      queries.map(async ({ host, api }): Promise<ReviewHostPart | null> => {
        try {
          const snapshot = await ensureTaskReviewSnapshot(api);
          return { host, cards: snapshot.cards, knownIds: snapshot.knownIds };
        } catch {
          return null;
        }
      }),
    );

    const validParts = parts.filter((part): part is ReviewHostPart => part !== null);
    const merged = collectHostReviewCards(validParts);
    const target = pickOldestReviewCard(merged, options.ownHost.id, {
      visited: shared.visited,
      currentAgent: currentRouteAgent(),
    });

    if (!target) {
      options.notifyEmpty(strings.empty);
      return null;
    }

    recordShortcutOpened(target, options.ownHost.id);
    const remoteServerId = target.host && !target.host.local ? target.host.id : undefined;
    const targetApi = remoteServerId ? (apiByHostId.get(remoteServerId) ?? options.ownApi) : options.ownApi;
    const beforeSnapshot = captureChatDomSnapshot();
    const promptPromise = readLastUserPrompt(targetApi, target.id);
    const onOpened = () => {
      scheduleScrollToLastUserPrompt(promptPromise, beforeSnapshot);
    };
    if (options.openDirect) {
      options.openDirect(target.id, remoteServerId, onOpened);
    } else if (options.openViaBoard) {
      options.openViaBoard(target.id, remoteServerId, onOpened);
    }
    return target;
  } finally {
    shared.running = false;
  }
}

function notifyWithFallback(message: string): void {
  const toast = sharedRuntime().toast;
  if (toast) {
    try {
      toast.show(message);
      return;
    } catch {
      // Mounted provider disappeared mid-call; fall back to DOM toast.
    }
  }
  showWebFallbackToast(message);
}

/**
 * Registers the "open earliest review task" action, default keybinding
 * (`Mod+Shift+U`), and Command Center item outside `contributeTasks()`.
 */
export function contributeOldestReviewShortcut(client: PluginClientContext): () => void {
  let live = true;
  let language = resolveTasksLanguage();
  let removeEntries: (() => void) | null = null;

  type OpenContext = Pick<PluginClientContext, "openScreen" | "paseo">;
  type Remove = () => void;
  const actions = client as PluginClientContext & {
    addAction?(item: {
      id: string;
      title: string;
      icon?: string;
      context: "global";
      run?(context: OpenContext): void;
    }): Remove;
    addKeybinding?(item: { action: string; combo: string; when?: { scope: string } }): Remove;
    addCommandCenterItem(item: { id: string; action: string; keywords: string[] }): Remove;
  };
  const native =
    Platform.OS === "web" &&
    typeof actions.addAction === "function" &&
    typeof actions.addKeybinding === "function";

  const runFallback = (context: OpenContext) => {
    const ownHost = ownHostInfo ?? { id: "__own__", label: "local" };
    void triggerOpenOldestReview({
      ownApi: context.paseo,
      ownHost,
      configuredHosts: sharedRuntime().configuredHosts,
      openViaBoard(agentId, serverId, onOpened) {
        const token = requestBoardOpen(ownHostInfo?.id ?? null, agentId, serverId, onOpened);
        context.openScreen({
          screenId: SCREEN_ID,
          params: { ...encodeBoardParams(lastBoardParams(ownHostInfo?.id)), openRequest: token },
        });
      },
      notifyEmpty: notifyWithFallback,
    });
  };

  const registerEntries = () => {
    const strings = STRINGS[language];
    if (native) {
      const removeAction = actions.addAction!({
        id: OPEN_OLDEST_REVIEW_ACTION_ID,
        title: strings.title,
        icon: "Inbox",
        context: "global",
        run: runFallback,
      });
      const removeBinding = actions.addKeybinding!({
        action: OPEN_OLDEST_REVIEW_ACTION_ID,
        combo: OPEN_OLDEST_REVIEW_COMBO,
      });
      const removeCommand = actions.addCommandCenterItem({
        id: OPEN_OLDEST_REVIEW_COMMAND_ID,
        action: OPEN_OLDEST_REVIEW_ACTION_ID,
        keywords: KEYWORDS,
      });
      setRegistered(true);
      return () => {
        setRegistered(false);
        removeCommand();
        removeBinding();
        removeAction();
      };
    }
    const removeCommand = client.addCommandCenterItem({
      id: OPEN_OLDEST_REVIEW_COMMAND_ID,
      title: strings.title,
      icon: "Inbox",
      context: "global",
      keywords: KEYWORDS,
      onSelect: runFallback,
    });
    return () => {
      void removeCommand();
    };
  };

  const applyEnabled = () => {
    const on = live && tasksEnabled() === true;
    if (on && !removeEntries) {
      removeEntries = registerEntries();
    } else if (!on && removeEntries) {
      removeEntries();
      removeEntries = null;
    }
  };

  const relabel = () => {
    const next = resolveTasksLanguage();
    if (!live || next === language) return;
    language = next;
    if (removeEntries) {
      removeEntries();
      removeEntries = registerEntries();
    }
  };

  const unsubscribeEnabled = subscribeTasksEnabled(applyEnabled);
  const unsubscribeLanguage = onTasksLanguageChange(relabel);
  const unsubscribePreferences = subscribeEnhancerPreferences(relabel);
  const unsubscribeHostLanguage = subscribeHostLanguage(relabel);
  applyEnabled();

  return () => {
    live = false;
    unsubscribeEnabled();
    unsubscribeLanguage();
    unsubscribePreferences();
    unsubscribeHostLanguage();
    removeEntries?.();
    removeEntries = null;
    setRegistered(false);
  };
}

function useSyncReviewContext(host: { id: string; label: string }, toast: ToastApi): readonly ConfiguredHost[] {
  const configuredHosts = useConfiguredHosts();
  useEffect(() => {
    ownHostInfo = { id: host.id, label: host.label };
  }, [host.id, host.label]);
  useEffect(() => {
    sharedRuntime().configuredHosts = configuredHosts;
  }, [configuredHosts]);
  useEffect(() => {
    const shared = sharedRuntime();
    shared.toast = toast;
    return () => {
      if (shared.toast === toast) shared.toast = null;
    };
  }, [toast]);
  return configuredHosts;
}

/** Scoped handler mounted only while the Tasks board is open and the action is registered. */
export function BoardOldestReviewHandler(props: {
  host: { id: string; label: string };
  navigation: PluginScreenProps["navigation"];
  toastMessage: (message: string) => void;
}) {
  const hooks = getActionHooks();
  const paseo = usePaseo();
  const toast = useToast();
  const configuredHosts = useSyncReviewContext(props.host, toast);
  const latest = useRef({ host: props.host, navigation: props.navigation, paseo, configuredHosts, toastMessage: props.toastMessage });
  latest.current = { host: props.host, navigation: props.navigation, paseo, configuredHosts, toastMessage: props.toastMessage };
  if (!hooks) return null;
  return <BoardOldestReviewBinding hooks={hooks} latest={latest} />;
}

function BoardOldestReviewBinding({
  hooks,
  latest,
}: {
  hooks: ActionHooks;
  latest: React.MutableRefObject<{
    host: { id: string; label: string };
    navigation: PluginScreenProps["navigation"];
    paseo: PaseoApi;
    configuredHosts: readonly ConfiguredHost[];
    toastMessage: (message: string) => void;
  }>;
}) {
  const scope = hooks.useActionScope(REVIEW_BOARD_SCOPE, { active: true });
  hooks.useActionHandler(
    OPEN_OLDEST_REVIEW_ACTION_ID,
    () => {
      const current = latest.current;
      void triggerOpenOldestReview({
        ownApi: current.paseo,
        ownHost: current.host,
        configuredHosts: current.configuredHosts,
        openDirect(agentId, serverId, onOpened) {
          const nav = latest.current.navigation;
          if (!nav) {
            latest.current.toastMessage(STRINGS[resolveTasksLanguage()].unavailable);
            return;
          }
          if (serverId) {
            nav.openAgent({ agentId, serverId });
            onOpened?.();
            return;
          }
          nav.openAgent({ agentId });
          openedTask(latest.current.paseo, agentId);
          onOpened?.();
        },
        notifyEmpty: (message) => latest.current.toastMessage(message),
      });
    },
    { scope },
  );
  return null;
}

/** Unscoped handler kept alive by the sidebar row so chat tabs get native toasts without leaving. */
export function SidebarOldestReviewHandler(props: {
  host: { id: string; label: string };
  openScreen: PluginSidebarItemProps["openScreen"];
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const configuredHosts = useSyncReviewContext(props.host, toast);
  const ready = useReviewShortcutReady();
  const latest = useRef({ host: props.host, paseo, configuredHosts, openScreen: props.openScreen, toast });
  latest.current = { host: props.host, paseo, configuredHosts, openScreen: props.openScreen, toast };
  const hooks = getActionHooks();
  if (!ready || !hooks) return null;
  return <SidebarOldestReviewBinding hooks={hooks} latest={latest} />;
}

function SidebarOldestReviewBinding({
  hooks,
  latest,
}: {
  hooks: ActionHooks;
  latest: React.MutableRefObject<{
    host: { id: string; label: string };
    paseo: PaseoApi;
    configuredHosts: readonly ConfiguredHost[];
    openScreen: PluginSidebarItemProps["openScreen"];
    toast: ToastApi;
  }>;
}) {
  hooks.useActionHandler(OPEN_OLDEST_REVIEW_ACTION_ID, () => {
    const current = latest.current;
    void triggerOpenOldestReview({
      ownApi: current.paseo,
      ownHost: current.host,
      configuredHosts: current.configuredHosts,
      openViaBoard(agentId, serverId, onOpened) {
        const cur = latest.current;
        const token = requestBoardOpen(cur.host.id, agentId, serverId, onOpened);
        cur.openScreen({
          screenId: SCREEN_ID,
          params: { ...encodeBoardParams(lastBoardParams(cur.host.id)), openRequest: token },
        });
      },
      notifyEmpty: (message) => latest.current.toast.show(message),
    });
  });
  return null;
}
