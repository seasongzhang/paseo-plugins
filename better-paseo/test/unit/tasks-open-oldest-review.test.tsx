import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

const mocks = vi.hoisted(() => ({
  clients: new Map<string, unknown>(),
  toastShow: vi.fn(),
  toastError: vi.fn(),
  routeAgent: null as { serverId: string; agentId: string } | null,
  fallbackToast: vi.fn(),
  interceptScroll: null as null | ((targetPromise: Promise<unknown>, before: unknown) => () => void),
}));

vi.mock("react-native", () => import("./helpers/rn-mock"));

vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => ({}),
  useHosts: () => [],
  useSettings: () => ({ status: "loading" }),
  getPaseoClient: (serverId: string) => {
    const client = mocks.clients.get(serverId);
    if (!client) throw new Error(`Host offline: ${serverId}`);
    return client;
  },
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  useToast: () => ({ show: mocks.toastShow, error: mocks.toastError }),
}));

vi.mock("../../client/web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../client/web")>();
  return {
    ...actual,
    currentRouteAgent: () => mocks.routeAgent,
    showWebFallbackToast: (message: string) => mocks.fallbackToast(message),
    scheduleScrollToLastUserPrompt: (
      targetPromise: Parameters<typeof actual.scheduleScrollToLastUserPrompt>[0],
      beforeSnapshot: Parameters<typeof actual.scheduleScrollToLastUserPrompt>[1],
    ) => {
      if (mocks.interceptScroll) return mocks.interceptScroll(targetPromise, beforeSnapshot);
      return actual.scheduleScrollToLastUserPrompt(targetPromise, beforeSnapshot);
    },
  };
});

import {
  OPEN_OLDEST_REVIEW_ACTION_ID,
  OPEN_OLDEST_REVIEW_COMBO,
  OPEN_OLDEST_REVIEW_COMMAND_ID,
  collectHostReviewCards,
  contributeOldestReviewShortcut,
  extractLastUserPromptFromEntries,
  pickOldestReviewCard,
  readLastUserPrompt,
  recordShortcutOpened,
  resetOldestReviewStateForTests,
  reviewCardGlobalKey,
  reviewCardSignature,
  triggerOpenOldestReview,
  type ReviewHostPart,
} from "../../client/tasks/open-oldest-review";
import {
  cancelPendingPromptScroll,
  captureChatDomSnapshot,
  scheduleScrollToLastUserPrompt,
  type LastUserPromptTarget,
} from "../../client/web";
import {
  consumeBoardOpenTarget,
  hasPendingBoardOpen,
  requestBoardOpen,
  resetBoardSessions,
} from "../../client/tasks/board/params";
import { resetTasksEnabled, setTasksEnabled } from "../../client/tasks/board/enabled";
import { ensureTaskReviewSnapshot, holdTasks, releaseTasksHolds } from "../../client/tasks/data";
import { getEnhancerPreferences, resetEnhancerPreferences, updateEnhancerPreferences } from "../../client/preferences";
import type { TaskCard, TaskHost } from "../../client/tasks/model";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";

function host(id: string, local: boolean, online = true): TaskHost {
  return { id, label: id, local, online };
}

function card(overrides: Partial<TaskCard> & Pick<TaskCard, "id">): TaskCard {
  return {
    title: overrides.id,
    lane: "review",
    status: "unread",
    provider: "codex",
    providerLabel: "Codex",
    providerMark: null,
    model: null,
    modelLabel: null,
    thinkingLabel: null,
    modeLabel: null,
    location: {
      projectId: null,
      projectKey: null,
      projectName: null,
      projectIcon: null,
      workspaceId: "ws-1",
      workspaceName: "ws",
      workspaceTitle: "ws",
      workspaceKind: "directory",
      branch: null,
      git: null,
      folder: "ws",
      folderName: "ws",
      cwd: "/tmp/ws",
      pullRequest: null,
    },
    labels: [],
    timing: {
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T01:00:00.000Z",
      turnStartedAt: null,
      attentionAt: "2026-12-26T01:00:00.000Z",
      lastUserMessageAt: null,
      lastTurnMs: null,
      lastTurnEndedAt: null,
    },
    context: null,
    usage: null,
    error: null,
    permission: null,
    parent: null,
    children: [],
    openTab: false,
    stoppable: false,
    ...overrides,
  };
}

function makeFakePaseoApi(agents: PaseoAgent[]): {
  api: PaseoApi;
  releases: Array<ReturnType<typeof vi.fn>>;
  unsubscribers: Array<ReturnType<typeof vi.fn>>;
} {
  const releases: Array<ReturnType<typeof vi.fn>> = [];
  const unsubscribers: Array<ReturnType<typeof vi.fn>> = [];
  const workspaces = [{ id: "ws-1", name: "ws", cwd: "/tmp/ws", kind: "directory", archivedAt: null }];
  const makeSub = <T,>(snapshot: T) => {
    const release = vi.fn(async () => {});
    const unsubscribe = vi.fn();
    releases.push(release);
    unsubscribers.push(unsubscribe);
    return {
      subscribe: (observer: (event: unknown) => void) => {
        void observer;
        return unsubscribe;
      },
      ready: Promise.resolve(snapshot),
      release,
    };
  };
  const api = {
    agents: {
      list: async (options?: { filter?: { statuses?: string[]; requiresAttention?: boolean }; subscribe?: unknown }) => {
        const wantsAttention = options?.filter?.requiresAttention === true;
        const matched = wantsAttention
          ? agents.filter((agent) => agent.requiresAttention)
          : agents.filter((agent) => options?.filter?.statuses?.includes(agent.status));
        const snapshot = {
          entries: matched.map((agent) => ({ agent })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
        return options?.subscribe ? { ...snapshot, subscription: makeSub(snapshot) } : snapshot;
      },
    },
    workspaces: {
      list: async (options?: { subscribe?: unknown }) => {
        const snapshot = {
          entries: workspaces,
          pageInfo: { hasMore: false, nextCursor: null },
        };
        return options?.subscribe ? { ...snapshot, subscription: makeSub(snapshot) } : snapshot;
      },
    },
    projects: {
      list: async () => ({ projects: [] }),
      subscribe: () => () => {},
    },
    providers: {
      listAvailable: async () => ({ providers: [] }),
      subscribe: () => () => {},
    },
  } as unknown as PaseoApi;
  return { api, releases, unsubscribers };
}

function fakeAgent(id: string, attentionTimestamp: string, overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id,
    title: id,
    cwd: "/tmp/ws",
    workspaceId: "ws-1",
    provider: "codex",
    status: "idle",
    requiresAttention: true,
    attentionReason: "finished",
    attentionTimestamp,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: attentionTimestamp,
    pendingPermissions: [],
    labels: {},
    ...overrides,
  } as unknown as PaseoAgent;
}

describe("open-oldest-review shortcut", () => {
  beforeEach(() => {
    vi.stubGlobal("__rnMockOS", "web");
    mocks.clients.clear();
    mocks.toastShow.mockReset();
    mocks.toastError.mockReset();
    mocks.fallbackToast.mockReset();
    mocks.routeAgent = null;
    mocks.interceptScroll = null;
    resetOldestReviewStateForTests();
    resetBoardSessions();
    resetTasksEnabled();
    resetEnhancerPreferences();
  });

  afterEach(() => {
    mocks.interceptScroll = null;
    resetOldestReviewStateForTests();
    resetBoardSessions();
    resetTasksEnabled();
    vi.unstubAllGlobals();
  });

  it("picks the earliest eligible review card with deterministic tie-breakers", () => {
    const own = host("host-a", true);
    const offline = host("host-off", false, false);
    const baseTiming = card({ id: "x" }).timing;
    const cards: TaskCard[] = [
      card({ id: "newer", host: own, timing: { ...baseTiming, attentionAt: "2026-12-26T03:00:00.000Z" } }),
      card({ id: "done-card", host: own, lane: "done", status: "done", timing: { ...baseTiming, attentionAt: "2026-12-26T00:01:00.000Z" } }),
      card({ id: "sub-card", host: own, subagent: { subtitle: "sub" }, parent: { id: "p", title: "p", missing: false, archived: false }, timing: { ...baseTiming, attentionAt: "2026-12-26T00:02:00.000Z" } }),
      card({ id: "arch-card", host: own, archived: "agent", timing: { ...baseTiming, attentionAt: "2026-12-26T00:03:00.000Z" } }),
      card({ id: "off-card", host: offline, timing: { ...baseTiming, attentionAt: "2026-12-26T00:04:00.000Z" } }),
      card({ id: "tie-b", host: own, timing: { ...baseTiming, createdAt: "2026-12-26T00:10:00.000Z", attentionAt: "2026-12-26T01:00:00.000Z" } }),
      card({ id: "tie-a-older-created", host: own, timing: { ...baseTiming, createdAt: "2026-12-26T00:05:00.000Z", attentionAt: "2026-12-26T01:00:00.000Z" } }),
      card({ id: "tie-z-same-created", host: own, timing: { ...baseTiming, createdAt: "2026-12-26T00:05:00.000Z", attentionAt: "2026-12-26T01:00:00.000Z" } }),
    ];

    expect(pickOldestReviewCard(cards, own.id)?.id).toBe("tie-a-older-created");

    expect(
      pickOldestReviewCard(cards, own.id, {
        currentAgent: { serverId: own.id, agentId: "tie-a-older-created" },
      })?.id,
    ).toBe("tie-z-same-created");
  });

  it("collects review cards across online hosts with own-host precedence", () => {
    const own = host("host-a", true);
    const remote = host("host-b", false, true);
    const offline = host("host-c", false, false);
    const parts: ReviewHostPart[] = [
      {
        host: own,
        knownIds: new Set(["shadowed"]),
        cards: [
          card({ id: "own-review", timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T02:00:00.000Z" } }),
        ],
      },
      {
        host: remote,
        knownIds: new Set(["shadowed", "remote-review"]),
        cards: [
          card({ id: "shadowed", timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T00:00:00.000Z" } }),
          card({ id: "remote-review", timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T01:00:00.000Z" } }),
        ],
      },
      {
        host: offline,
        knownIds: new Set(["offline-review"]),
        cards: [
          card({ id: "offline-review", timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-25T23:00:00.000Z" } }),
        ],
      },
    ];

    const collected = collectHostReviewCards(parts);
    expect(collected.map((item) => [item.host?.id, item.id])).toEqual([
      ["host-a", "own-review"],
      ["host-b", "remote-review"],
    ]);
  });

  it("sweeps visited cards in order, prunes cleared cards, and re-admits changed signatures", () => {
    const own = host("host-a", true);
    const a = card({ id: "a", host: own, timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T01:00:00.000Z" } });
    const b = card({ id: "b", host: own, timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T02:00:00.000Z" } });
    const c = card({ id: "c", host: own, timing: { ...card({ id: "x" }).timing, attentionAt: "2026-12-26T03:00:00.000Z" } });

    const visited = (globalThis as unknown as { __betterPaseoOldestReviewV1: { visited: Map<string, { signature: string; openedAt: number }> } }).__betterPaseoOldestReviewV1.visited;

    expect(pickOldestReviewCard([c, b, a], own.id, { visited })?.id).toBe("a");
    recordShortcutOpened(a, own.id);
    expect(pickOldestReviewCard([c, b, a], own.id, { visited })?.id).toBe("b");
    recordShortcutOpened(b, own.id);
    expect(pickOldestReviewCard([c, b, a], own.id, { visited })?.id).toBe("c");
    recordShortcutOpened(c, own.id);
    expect(pickOldestReviewCard([c, b, a], own.id, { visited })).toBeNull();

    // Remove `b` (cleared to done): its visited key is pruned.
    expect(pickOldestReviewCard([c, a], own.id, { visited })).toBeNull();
    expect(visited.has(reviewCardGlobalKey(b, own.id))).toBe(false);

    // Update `a`'s signature (new turn completed): `a` becomes eligible again.
    const aUpdated = card({ id: "a", host: own, timing: { ...a.timing, attentionAt: "2026-12-26T04:00:00.000Z" } });
    expect(reviewCardSignature(aUpdated)).not.toBe(reviewCardSignature(a));
    expect(pickOldestReviewCard([c, aUpdated], own.id, { visited })?.id).toBe("a");
  });

  it("supports hasPendingBoardOpen and consumeBoardOpenTarget with explicit and wildcard hosts", () => {
    const exactToken = requestBoardOpen("host-a", "agent-1");
    expect(hasPendingBoardOpen("host-a", exactToken)).toBe(true);
    expect(hasPendingBoardOpen("host-b", exactToken)).toBe(false);
    expect(consumeBoardOpenTarget("host-a", exactToken)).toEqual({ agentId: "agent-1" });
    expect(hasPendingBoardOpen("host-a", exactToken)).toBe(false);

    const wildToken = requestBoardOpen(null, "agent-2", "host-remote");
    expect(hasPendingBoardOpen("host-any", wildToken)).toBe(true);
    expect(consumeBoardOpenTarget("host-any", wildToken)).toEqual({ agentId: "agent-2", serverId: "host-remote" });
    expect(hasPendingBoardOpen("host-any", wildToken)).toBe(false);
  });

  it("resolves ensureTaskReviewSnapshot on cold store (releasing temp subs) and immediately on warm store", async () => {
    const { api, releases, unsubscribers } = makeFakePaseoApi([
      fakeAgent("rev-1", "2026-12-26T01:00:00.000Z"),
    ]);

    const cold = await ensureTaskReviewSnapshot(api, 2_000);
    expect(cold.reviewKnown).toBe(true);
    expect(cold.cards.map((item) => item.id)).toEqual(["rev-1"]);
    expect(unsubscribers.length).toBeGreaterThan(0);
    for (const stop of unsubscribers) expect(stop).toHaveBeenCalledTimes(1);
    for (const release of releases) expect(release).toHaveBeenCalledTimes(1);

    // Warm store via holdTasks (like an open sidebar or board): zero extra subscriptions.
    holdTasks(api, "intent", null);
    try {
      const firstWarm = await ensureTaskReviewSnapshot(api, 2_000);
      expect(firstWarm.reviewKnown).toBe(true);
      expect(firstWarm.cards.map((item) => item.id)).toEqual(["rev-1"]);
      const warmSubCount = unsubscribers.length;
      const secondWarm = await ensureTaskReviewSnapshot(api, 2_000);
      expect(secondWarm.reviewKnown).toBe(true);
      expect(secondWarm.cards.map((item) => item.id)).toEqual(["rev-1"]);
      expect(unsubscribers.length).toBe(warmSubCount);
    } finally {
      releaseTasksHolds();
    }
  });

  it("registers action, Mod+Shift+U binding, and Command Center item and handles fallback run", async () => {
    const previousLanguage = getEnhancerPreferences().language;
    updateEnhancerPreferences?.({ language: "zh" });
    try {
      const actions = new Map<string, { id: string; title: string; run?: (ctx: { openScreen: (input: unknown) => void; paseo: PaseoApi }) => void }>();
      const bindings = new Map<string, { action: string; combo: string }>();
      const commands = new Map<string, { id: string; action: string }>();
      const client = {
        addAction: (item: { id: string; title: string; run?: (ctx: { openScreen: (input: unknown) => void; paseo: PaseoApi }) => void }) => {
          actions.set(item.id, item);
          return () => { actions.delete(item.id); };
        },
        addKeybinding: (item: { action: string; combo: string }) => {
          bindings.set(item.action, item);
          return () => { bindings.delete(item.action); };
        },
        addCommandCenterItem: (item: { id: string; action: string }) => {
          commands.set(item.id, item);
          return () => { commands.delete(item.id); };
        },
      };

      const cleanup = contributeOldestReviewShortcut(client as never);
      try {
        expect(actions.size).toBe(0);
        setTasksEnabled(true);
        expect(actions.get(OPEN_OLDEST_REVIEW_ACTION_ID)?.title).toBe("打开最早待查看会话");
        expect(bindings.get(OPEN_OLDEST_REVIEW_ACTION_ID)).toEqual({
          action: OPEN_OLDEST_REVIEW_ACTION_ID,
          combo: OPEN_OLDEST_REVIEW_COMBO,
        });
        expect(commands.get(OPEN_OLDEST_REVIEW_COMMAND_ID)).toMatchObject({
          id: OPEN_OLDEST_REVIEW_COMMAND_ID,
          action: OPEN_OLDEST_REVIEW_ACTION_ID,
        });

        const emptyApi = makeFakePaseoApi([]).api;
        const openScreen = vi.fn();
        actions.get(OPEN_OLDEST_REVIEW_ACTION_ID)!.run!({ openScreen, paseo: emptyApi });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(openScreen).not.toHaveBeenCalled();
        expect(mocks.fallbackToast).toHaveBeenCalledWith("没有待查看的会话");

        const populatedApi = makeFakePaseoApi([
          fakeAgent("later", "2026-12-26T05:00:00.000Z"),
          fakeAgent("earlier", "2026-12-26T02:00:00.000Z"),
        ]).api;
        actions.get(OPEN_OLDEST_REVIEW_ACTION_ID)!.run!({ openScreen, paseo: populatedApi });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(openScreen).toHaveBeenCalledTimes(1);
        const route = openScreen.mock.calls[0]![0] as { screenId: string; params: { openRequest: string } };
        expect(route.screenId).toBe("tasks");
        const consumed = consumeBoardOpenTarget("host-any", route.params.openRequest);
        expect(consumed).toMatchObject({ agentId: "earlier" });
        expect(typeof consumed?.onOpened).toBe("function");

        setTasksEnabled(false);
        expect(actions.size).toBe(0);
        expect(bindings.size).toBe(0);
        expect(commands.size).toBe(0);
      } finally {
        cleanup();
      }
      expect(actions.size).toBe(0);
    } finally {
      updateEnhancerPreferences?.({ language: previousLanguage });
    }
  });

  it("uses triggerOpenOldestReview directly across hosts and notifies empty after sweep", async () => {
    const ownApi = makeFakePaseoApi([fakeAgent("own-2", "2026-12-26T03:00:00.000Z")]).api;
    const remoteApi = makeFakePaseoApi([fakeAgent("rem-1", "2026-12-26T01:00:00.000Z")]).api;
    mocks.clients.set("host-b", remoteApi);

    const openDirect = vi.fn();
    const notifyEmpty = vi.fn();
    const opts = {
      ownApi,
      ownHost: { id: "host-a", label: "Host A" },
      configuredHosts: [
        { serverId: "host-a", label: "Host A", status: "online" },
        { serverId: "host-b", label: "Host B", status: "online" },
      ],
      openDirect,
      notifyEmpty,
    };

    const first = await triggerOpenOldestReview(opts);
    expect(first?.id).toBe("rem-1");
    expect(openDirect).toHaveBeenLastCalledWith("rem-1", "host-b", expect.any(Function));

    const second = await triggerOpenOldestReview(opts);
    expect(second?.id).toBe("own-2");
    expect(openDirect).toHaveBeenLastCalledWith("own-2", undefined, expect.any(Function));

    const third = await triggerOpenOldestReview(opts);
    expect(third).toBeNull();
    expect(notifyEmpty).toHaveBeenCalledTimes(1);
  });

  it("extracts the last user prompt metadata and pages backward when needed", async () => {
    expect(
      extractLastUserPromptFromEntries([
        { seqStart: 1, item: { type: "user_message", messageId: "m1", text: "first" } },
        { seqStart: 2, item: { type: "assistant_message", text: "reply 1" } },
        { seqStart: 5, item: { type: "user_message", clientMessageId: "c5", messageId: "m5", text: "  latest\n  question  " } },
        { seqStart: 6, item: { type: "tool_call" } },
      ]),
    ).toEqual({
      messageIds: ["c5", "m5"],
      seq: 5,
      textSnippet: "latest question",
    });

    const refetch = vi.fn()
      .mockResolvedValueOnce({
        entries: [{ seqStart: 20, item: { type: "assistant_message", text: "still replying" } }],
        hasOlder: true,
        startCursor: { epoch: "e1", seq: 20 },
      })
      .mockResolvedValueOnce({
        entries: [{ seqStart: 12, item: { type: "user_message", messageId: "m12", text: "earlier prompt" } }],
        hasOlder: false,
        startCursor: null,
      });
    const api = {
      agents: { ref: () => ({ timeline: { refetch } }) },
    } as unknown as PaseoApi;

    expect(await readLastUserPrompt(api, "agent-x")).toEqual({
      messageIds: ["m12"],
      seq: 12,
      textSnippet: "earlier prompt",
    });
    expect(refetch).toHaveBeenCalledTimes(2);
    expect(refetch).toHaveBeenNthCalledWith(2, {
      direction: "before",
      cursor: { epoch: "e1", seq: 20 },
      projection: "projected",
      limit: 150,
    });

    const failingApi = {
      agents: { ref: () => ({ timeline: { refetch: async () => { throw new Error("boom"); } } }) },
    } as unknown as PaseoApi;
    expect(await readLastUserPrompt(failingApi, "agent-x")).toBeNull();
  });

  it("reads the last prompt from the target host API and passes it via onOpened", async () => {
    const ownApi = makeFakePaseoApi([]).api;
    const remoteBase = makeFakePaseoApi([fakeAgent("rem-1", "2026-12-26T01:00:00.000Z")]).api;
    const remoteRefetch = vi.fn(async () => ({
      entries: [{ seqStart: 9, item: { type: "user_message", clientMessageId: "cid-9", messageId: "mid-9", text: "remote question" } }],
      hasOlder: false,
      startCursor: null,
    }));
    const remoteApi = {
      ...remoteBase,
      agents: {
        ...remoteBase.agents,
        ref: (id: string) => ({ id, timeline: { refetch: remoteRefetch } }),
      },
    } as unknown as PaseoApi;
    mocks.clients.set("host-b", remoteApi);

    let capturedPromise: Promise<unknown> | null = null;
    mocks.interceptScroll = (promptPromise) => {
      capturedPromise = promptPromise;
      return () => {};
    };

    let savedOnOpened: (() => void) | undefined;
    await triggerOpenOldestReview({
      ownApi,
      ownHost: { id: "host-a", label: "Host A" },
      configuredHosts: [
        { serverId: "host-a", label: "Host A", status: "online" },
        { serverId: "host-b", label: "Host B", status: "online" },
      ],
      openDirect: (_id, _serverId, onOpened) => {
        savedOnOpened = onOpened;
      },
      notifyEmpty: vi.fn(),
    });

    expect(remoteRefetch).toHaveBeenCalledTimes(1);
    expect(savedOnOpened).toBeTypeOf("function");
    savedOnOpened?.();
    expect(capturedPromise).not.toBeNull();
    expect(await capturedPromise).toEqual({
      messageIds: ["cid-9", "mid-9"],
      seq: 9,
      textSnippet: "remote question",
    });
  });
});

describe("scheduleScrollToLastUserPrompt", () => {
  interface FakeRow {
    messageId?: string;
    testId?: string;
    historyRowId?: string;
    textContent?: string;
    offsetTop: number;
    height: number;
    element: {
      dataset: Record<string, string>;
      textContent: string;
      getClientRects: () => Array<{ top: number }>;
      getBoundingClientRect: () => { top: number; height: number };
      click: ReturnType<typeof vi.fn>;
    };
  }

  function createHarness(chatsConfig: Array<{
    clientHeight: number;
    scrollHeight: number;
    scrollTop: number;
    rows: Array<{ messageId?: string; testId?: string; historyRowId?: string; textContent?: string; offsetTop: number; height: number }>;
    ticks?: Record<number, ReturnType<typeof vi.fn>>;
  }>) {
    let now = 0;
    let nextRaf = 1;
    const rafQueue = new Map<number, () => void>();
    const winTarget = new EventTarget();
    const fakeWindow = Object.assign(winTarget, {
      location: { pathname: "/h/host-a/agent/old" },
      requestAnimationFrame: (cb: () => void) => {
        const id = nextRaf++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue.delete(id);
      },
    });

    const chats = chatsConfig.map((cfg) => {
      const wheelEvents: Array<{ deltaY?: number; scrollTopAtDispatch: number }> = [];
      let scrollTop = cfg.scrollTop;
      const rows: FakeRow[] = cfg.rows.map((row) => ({
        ...row,
        element: {
          dataset: {},
          textContent: row.textContent ?? "",
          getClientRects: () => [{ top: row.offsetTop - scrollTop }],
          getBoundingClientRect: () => ({ top: row.offsetTop - scrollTop, height: row.height }),
          click: vi.fn(),
        },
      }));
      const tickElements = new Map<number, { click: ReturnType<typeof vi.fn> }>();
      for (const [seq, fn] of Object.entries(cfg.ticks ?? {})) {
        tickElements.set(Number(seq), { click: fn });
      }
      const chat = {
        clientHeight: cfg.clientHeight,
        scrollHeight: cfg.scrollHeight,
        get scrollTop() {
          return scrollTop;
        },
        set scrollTop(value: number) {
          scrollTop = value;
        },
        wheelEvents,
        parentElement: null as unknown,
        getClientRects: () => [{ top: 0 }],
        getBoundingClientRect: () => ({ top: 0, height: cfg.clientHeight }),
        dispatchEvent: (event: Event & { deltaY?: number }) => {
          wheelEvents.push({ deltaY: event.deltaY, scrollTopAtDispatch: scrollTop });
          return winTarget.dispatchEvent(event);
        },
        contains: () => false,
        querySelector: (selector: string) => {
          const msgMatch = /^\[data-message-id="(.+)"\]$/.exec(selector);
          if (msgMatch) {
            const id = msgMatch[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
            return rows.find((r) => r.messageId === id)?.element ?? null;
          }
          const tickMatch = /^\[data-testid="chat-outline-tick-(\d+)"\]$/.exec(selector);
          if (tickMatch) {
            return tickElements.get(Number(tickMatch[1])) ?? null;
          }
          if (selector === '[data-history-row-id], [data-testid="user-message"]') {
            return rows.find((r) => r.historyRowId || r.testId === "user-message")?.element ?? null;
          }
          return null;
        },
        querySelectorAll: (selector: string) => {
          if (selector === '[data-testid="user-message"]') {
            return rows.filter((r) => r.testId === "user-message").map((r) => r.element);
          }
          if (selector === "[data-history-row-id]") {
            return rows.filter((r) => r.historyRowId).map((r) => r.element);
          }
          return [];
        },
      };
      return { chat, rows, wheelEvents, tickElements };
    });

    const fakeDocument = {
      activeElement: null as unknown,
      querySelectorAll: (selector: string) => {
        if (selector === '[data-testid="agent-chat-scroll"]') return chats.map((c) => c.chat);
        return [];
      },
    };

    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal(
      "WheelEvent",
      class FakeWheelEvent extends Event {
        deltaY: number;
        constructor(type: string, init?: { deltaY?: number; bubbles?: boolean; cancelable?: boolean }) {
          super(type, init);
          this.deltaY = init?.deltaY ?? 0;
        }
      },
    );

    const flushFrame = async (advanceMs = 16) => {
      now += advanceMs;
      for (let i = 0; i < 3; i++) await Promise.resolve();
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of pending) cb();
    };

    return {
      chats,
      fakeWindow,
      flushFrame,
      hasPendingRaf: () => rafQueue.size > 0,
      setTime: (t: number) => { now = t; },
    };
  }

  beforeEach(() => {
    vi.stubGlobal("__rnMockOS", "web");
    cancelPendingPromptScroll();
  });

  afterEach(() => {
    cancelPendingPromptScroll();
    vi.unstubAllGlobals();
  });

  it("aligns the matched data-message-id in the right split pane and dispatches synthetic upward wheel first", async () => {
    const h = createHarness([
      {
        clientHeight: 600,
        scrollHeight: 2400,
        scrollTop: 1800,
        rows: [{ messageId: "other-pane-msg", testId: "user-message", offsetTop: 900, height: 80 }],
      },
      {
        clientHeight: 600,
        scrollHeight: 2400,
        scrollTop: 1800,
        rows: [{ messageId: "target-msg", testId: "user-message", offsetTop: 1200, height: 90 }],
      },
    ]);

    const target: LastUserPromptTarget = { messageIds: ["target-msg"], seq: 4, textSnippet: "hello" };
    scheduleScrollToLastUserPrompt(Promise.resolve(target), null);

    await h.flushFrame(16);
    expect(h.chats[0]!.chat.scrollTop).toBe(1800);
    // 1200 - 8 (PROMPT_TOP_INSET_PX) = 1192
    expect(h.chats[1]!.chat.scrollTop).toBe(1192);
    expect(h.chats[1]!.wheelEvents.length).toBe(1);
    expect(h.chats[1]!.wheelEvents[0]!.deltaY).toBeLessThan(0);
    expect(h.chats[1]!.wheelEvents[0]!.scrollTopAtDispatch).toBe(1800);
    expect(h.hasPendingRaf()).toBe(true);

    // Simulate Paseo snapping back to bottom at +200ms: controller must re-align cleanly!
    h.chats[1]!.chat.scrollTop = 1800;
    await h.flushFrame(200);
    expect(h.chats[1]!.chat.scrollTop).toBe(1192);

    // First aligned frame starts stableSince; must remain active until 420ms of stability.
    await h.flushFrame(220);
    expect(h.hasPendingRaf()).toBe(true);
    await h.flushFrame(220);
    expect(h.hasPendingRaf()).toBe(true);
    await h.flushFrame(220);
    expect(h.hasPendingRaf()).toBe(false);
  });

  it("cancels immediately on real user wheel, pointerdown, or ArrowUp keydown", async () => {
    for (const emit of [
      (win: EventTarget) => win.dispatchEvent(new Event("wheel")),
      (win: EventTarget) => win.dispatchEvent(new Event("pointerdown")),
      (win: EventTarget) => win.dispatchEvent(Object.assign(new Event("keydown"), { key: "ArrowUp" })),
    ]) {
      const h = createHarness([
        {
          clientHeight: 600,
          scrollHeight: 2400,
          scrollTop: 1800,
          rows: [{ messageId: "m1", testId: "user-message", offsetTop: 1000, height: 80 }],
        },
      ]);
      scheduleScrollToLastUserPrompt(Promise.resolve({ messageIds: ["m1"], seq: 1, textSnippet: "" }), null);
      await h.flushFrame(16);
      expect(h.hasPendingRaf()).toBe(true);
      emit(h.fakeWindow);
      expect(h.hasPendingRaf()).toBe(false);
      cancelPendingPromptScroll();
    }
  });

  it("falls back to textSnippet matching and clamps at bottom when prompt + reply fits viewport", async () => {
    const h = createHarness([
      {
        clientHeight: 600,
        scrollHeight: 1000,
        scrollTop: 400,
        rows: [
          { testId: "user-message", textContent: "Please   review\nmy  latest diff", offsetTop: 700, height: 60 },
        ],
      },
    ]);

    scheduleScrollToLastUserPrompt(
      Promise.resolve({ messageIds: [], seq: null, textSnippet: "Please review my latest diff" }),
      null,
    );
    await h.flushFrame(16);
    // maxScrollTop is 400 (1000 - 600), so desired (692) clamps to 400
    expect(h.chats[0]!.chat.scrollTop).toBe(400);
    await h.flushFrame(450);
    expect(h.hasPendingRaf()).toBe(false);
  });

  it("clicks chat-outline-tick-${seq} when the target row is virtualized off-DOM", async () => {
    const tickClick = vi.fn();
    const h = createHarness([
      {
        clientHeight: 600,
        scrollHeight: 3000,
        scrollTop: 2400,
        rows: [{ messageId: "other", testId: "user-message", offsetTop: 2500, height: 80 }],
        ticks: { 17: tickClick },
      },
    ]);
    const before = captureChatDomSnapshot();
    h.fakeWindow.location.pathname = "/h/host-a/agent/new";

    scheduleScrollToLastUserPrompt(
      Promise.resolve({ messageIds: ["missing-from-dom"], seq: 17, textSnippet: "missing prompt" }),
      before,
    );
    await h.flushFrame(16);
    expect(tickClick).toHaveBeenCalledTimes(1);
    cancelPendingPromptScroll();
  });
});
