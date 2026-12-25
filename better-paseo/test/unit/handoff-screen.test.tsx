import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { it, expect, vi } from "vitest";
import "./helpers/quiet-renderer";

vi.mock("react-native", () => import("./helpers/rn-mock"));
vi.mock("@getpaseo/plugin/client/ui", () => ({ copyText: vi.fn() }));
const { local, peer, create, open } = vi.hoisted(() => {
  const source = { id: "s", status: "error", cwd: "/Users/demo/workspace/report", title: "预算", provider: "codex" };
  const create = vi.fn(async (_request: unknown) => ({ id: "new-agent" }));
  const open = vi.fn();
  const page = { entries: [{ item: { type: "user_message", text: "只检查" }, seqStart: 1 }], epoch: "a", window: { nextSeq: 2 } };
  const local = { agents: {
    list: async () => ({ entries: [{ agent: source }], pageInfo: {} }),
    ref: () => ({ refresh: async () => ({ agent: source }), timeline: { refetch: async () => page } }),
  } };
  const peer = {
    agents: { list: async () => ({ entries: [], pageInfo: {} }), create },
    providers: { listAvailable: async () => ({ providers: [{ provider: "claude", available: true }] }) },
    workspaces: { list: async () => ({ entries: [{ projectRootPath: "F:\\workspace\\other" }] }) },
  };
  return { local, peer, create, open };
});
vi.mock("@getpaseo/plugin/client", () => ({
  usePaseo: () => local,
  getPaseoClient: (id: string) => { if (id !== "peer") throw new Error(); return peer; },
  useHosts: () => [
    { serverId: "mac", label: "Mac", status: "online" },
    { serverId: "peer", label: "Windows", status: "online" },
    { serverId: "offline", label: "Other", status: "offline" },
  ],
}));
import { HandoffScreen, contributeHandoff } from "../../client/handoff-screen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("opens the current session via a local slash command without sending", () => {
  const openScreen = vi.fn();
  const addSlashCommand = vi.fn();
  const addCommandCenterItem = vi.fn();
  contributeHandoff({ addSlashCommand, addCommandCenterItem, addScreen: vi.fn() } as never);
  const slash = addSlashCommand.mock.calls[0]![0];
  expect(slash.name).toBe("bp-handoff");
  slash.onSubmit({ agent: { id: "s" }, openScreen });
  expect(openScreen).toHaveBeenCalledWith({ screenId: "work-handoff", params: { source: "s" } });
  addCommandCenterItem.mock.calls[0]![0].onSelect({ openScreen });
  expect(openScreen).toHaveBeenLastCalledWith({ screenId: "work-handoff" });
  expect(create).not.toHaveBeenCalled();
});

it("maps a Mac draft, waits for review, ignores double taps and navigates to the Windows agent", async () => {
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<HandoffScreen {...{
      theme: { colors: {} }, params: { source: "s" }, host: { id: "mac", label: "Mac" },
      navigation: { openAgent: open },
    } as unknown as React.ComponentProps<typeof HandoffScreen>} />);
  });
  const button = (label: string) => view.root.findAll(n => n.props.accessibilityLabel === label).at(-1)!.props;
  await act(async () => { button("Windows").onPress(); });
  expect(button("目标工作目录").value).toBe("F:\\workspace\\report");
  expect(button("交接稿").value).toContain("只检查");
  await act(async () => { button("交接稿").onChangeText("继续只读核对报表"); button("claude").onPress(); });
  expect(create).not.toHaveBeenCalled();
  await act(async () => {
    const press = button("确认发送并接手").onPress;
    await Promise.all([press(), press()]);
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ prompt: "继续只读核对报表", cwd: "F:\\workspace\\report" }));
  await act(async () => { button("打开接手会话").onPress(); });
  expect(open).toHaveBeenCalledWith({ agentId: "new-agent", serverId: "peer" });
  await act(async () => { view.unmount(); });
});
