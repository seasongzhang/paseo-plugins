import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: "Icon", copyText: async () => true, useToast: () => ({ show() {}, error() {}, success() {} }),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({ status: "loading" }), usePaseo: () => null,
  useRpc: () => async () => null,
}));

import { SyntaxHighlightBlock } from "../../client/components/syntax-highlight";
import { MarkdownView } from "../../client/components/markdown/markdown-view";
import { buildThemeTokens } from "../../client/components/theme-tokens";
import {
  GENUI_FENCE_EMBED_GLOBAL,
  GenUiEmbedContext,
  genuiFenceEmbed,
  genuiStateKey,
  type GenUiEmbedScope,
  type GenUiFenceEmbedProps,
} from "../../client/components/markdown/render/genui-embed";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tokens = buildThemeTokens({
  surface0: "#fff", surface1: "#eee", surface2: "#ddd", border: "#ccc",
  foreground: "#111", foregroundMuted: "#666", accent: "#00f", accentForeground: "#fff",
  statusSuccess: "#198754", statusWarning: "#a36a00", statusDanger: "#d92d20",
});

const theme = { colors: { foreground: "#111", background: "#fff" } } as unknown as GenUiEmbedScope["theme"];
const send = async (_text: string) => {};
const scope: GenUiEmbedScope = { agentId: "agent-1", stateKeyPrefix: "t1", theme, compact: false, send };
const fence = (language: string, code = "Card(\"Hi\", [])") => "```" + language + "\n" + code + "\n```";
const view = (text: string, reply = true, withScope: GenUiEmbedScope | null = scope) =>
  React.createElement(
    GenUiEmbedContext.Provider,
    { value: withScope },
    React.createElement(MarkdownView, { text, tokens, variant: "document", assistantReply: reply }),
  );

type FenceProps = GenUiFenceEmbedProps;
const FakeFence = (props: FenceProps) => React.createElement("FakeGenUiFence", props);
let renderer: ReturnType<typeof TestRenderer.create>;

function registerFence(api: unknown = { apiVersion: 1, Fence: FakeFence }) {
  (globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL] = api;
}

afterEach(() => {
  act(() => renderer?.unmount());
  delete (globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL];
  vi.clearAllMocks();
});

describe("Gen-UI fences in a reply rendered by better-paseo", () => {
  it("hands a reply's ui and app fences to genui's registered renderer", () => {
    registerFence();
    act(() => { renderer = TestRenderer.create(view("Intro.\n\n" + fence("ui"))); });
    const fences = renderer.root.findAllByType(FakeFence);
    expect(fences).toHaveLength(1);
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(0);
    expect(fences[0]!.props).toMatchObject({
      code: "Card(\"Hi\", [])",
      language: "ui",
      complete: true,
      agentId: "agent-1",
      theme,
      compact: false,
      platform: "ios",
      send,
    });
    expect(fences[0]!.props.stateKey).toMatch(/^paseo\.genui:agent-1:t1:ui:/);
  });

  it("keeps an app fence as an app block and leaves other languages to the code renderer", () => {
    registerFence();
    act(() => { renderer = TestRenderer.create(view(fence("app", "<b>hi</b>") + "\n\n" + fence("ts", "const x = 1;"))); });
    const fences = renderer.root.findAllByType(FakeFence);
    expect(fences).toHaveLength(1);
    expect(fences[0]!.props).toMatchObject({ language: "app", code: "<b>hi</b>" });
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(1);
  });

  it("falls back to the code block when genui is absent or incompatible", () => {
    act(() => { renderer = TestRenderer.create(view(fence("ui"))); });
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(1);
    act(() => renderer.unmount());
    registerFence({ apiVersion: 2, Fence: FakeFence });
    act(() => { renderer = TestRenderer.create(view(fence("ui"))); });
    expect(renderer.root.findAllByType(FakeFence)).toHaveLength(0);
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(1);
  });

  it("only routes replies, and only inside a Tasks-details scope", () => {
    registerFence();
    act(() => { renderer = TestRenderer.create(view(fence("ui"), false, scope)); });
    expect(renderer.root.findAllByType(FakeFence)).toHaveLength(0);
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(1);
    act(() => renderer.unmount());
    act(() => { renderer = TestRenderer.create(view(fence("ui"), true, null)); });
    expect(renderer.root.findAllByType(FakeFence)).toHaveLength(0);
    expect(renderer.root.findAllByType(SyntaxHighlightBlock)).toHaveLength(1);
  });

  it("keys state by agent, reply and fence content", () => {
    registerFence();
    const one = genuiStateKey({ agentId: "a", stateKeyPrefix: "t1" }, "Card()", "ui");
    const same = genuiStateKey({ agentId: "a", stateKeyPrefix: "t1" }, "Card()", "ui");
    const otherReply = genuiStateKey({ agentId: "a", stateKeyPrefix: "t2" }, "Card()", "ui");
    const otherCode = genuiStateKey({ agentId: "a", stateKeyPrefix: "t1" }, "Card(\"b\")", "ui");
    expect(one).toBe(same);
    expect(one).not.toBe(otherReply);
    expect(one).not.toBe(otherCode);
    expect(genuiFenceEmbed()).toBe(FakeFence);
  });
});
