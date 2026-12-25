import { describe, it, expect, vi } from "vitest";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import { buildBrief, canReceive, deliver, mappedDirectory, readBrief, sameDirectory, type Destination } from "../../client/handoff";

const cwd = "/Users/demo/workspace/项目 a";
const win = "F:\\workspace\\项目 a";
const src = { id: "s", cwd, title: "进度", status: "error", provider: "codex", updatedAt: "t", pendingPermissions: [] } as unknown as PaseoAgent;
const dest = { ...src, id: "d", cwd: win, status: "idle", provider: "claude" } as PaseoAgent;
const entries = [
  { type: "user_message", text: "检查报表，不改代码" },
  { type: "reasoning", text: "internal" },
  { type: "tool_call", detail: { type: "shell", output: "tool-data", command: "private" } },
  { type: "tool_call", detail: { type: "edit", filePath: cwd + "/docs/note.md", newString: "private" } },
  { type: "assistant_message", text: "已复现\n```ui\nCard(123)\n```\n待验证移动端" },
  { type: "user_message", text: "继续\nAuthorization: Bearer example_hidden\nhttps://a.org/?token=another_hidden" },
  { type: "error", text: "internal" },
].map((item, seqStart) => ({ item, seqStart })) as unknown as Parameters<typeof buildBrief>[1];
const refetch = vi.fn(async () => ({ entries, epoch: "one", window: { nextSeq: 8 } }));
function api(agent: PaseoAgent) {
  const send = vi.fn(), create = vi.fn(async () => ({ id: "created" }));
  const client = {
    agents: {
      ref: () => ({ refresh: async () => ({ agent }), timeline: { refetch }, send }),
      create,
    },
    providers: { listAvailable: async () => ({ providers: [{provider:"claude", available:true}] }) },
  } as unknown as PaseoApi;
  return { client, send, create };
}

describe("client handoff", () => {
  it("maps a synchronized suffix across platforms, including a third Mac path", () => {
    expect(mappedDirectory(cwd, ["F:\\workspace\\another"])).toBe(win);
    expect(mappedDirectory(win, ["/Users/alice/workspace/demo"])).toBe("/Users/alice/workspace/项目 a");
    expect(mappedDirectory(cwd, [cwd])).toBe(cwd);
    expect(sameDirectory(win, "f:/workspace/项目 a/")).toBe(true);
    expect(sameDirectory(cwd, cwd + "-copy")).toBe(false);
    expect(mappedDirectory("/tmp/secret", [win])).toBe("");
    expect(mappedDirectory(cwd + "/../escape", [win])).toBe("");
    expect(mappedDirectory(cwd, [])).toBe("");
  });
  it("uses messages and workspace edit names only, even when the source ran out of quota", async () => {
    const { client, send } = api(src);
    const { text } = await readBrief(client, src);
    expect(text).toContain("检查报表，不改代码");
    expect(text).toContain("待验证移动端");
    expect(text).toContain("docs/note.md");
    expect(text.match(/检查报表/g)).toHaveLength(1);
    expect(text).not.toMatch(/internal|tool-data|private|example_hidden|another_hidden|Card\(/);
    expect(send).not.toHaveBeenCalled();
  });
  it("keeps the latest request even across a long tail of tools", async () => {
    refetch.mockResolvedValueOnce({ entries: entries.slice(0, 1), epoch: "one", window: { nextSeq: 8 } })
      .mockResolvedValueOnce({ entries: [], epoch: "one", window: { nextSeq: 8 },
        hasOlder: true, startCursor: { epoch: "one", seq: 7 } } as never)
      .mockResolvedValueOnce({ entries: entries.slice(1), epoch: "one", window: { nextSeq: 8 } });
    const brief = await readBrief(api(src).client, src);
    expect(brief.text).toContain("检查报表");
    expect(brief.text).toContain("继续");
  });
  it("rejects sensitive lines added after review", async () => {
    const a = api(src), b = api(dest);
    await expect(deliver({ api: a.client, host: "A", agent: src, revision: "one:8" }, b.client,
      { host: "B", cwd: win, agent: dest }, "密码：example", "one")).rejects.toThrow("凭据");
    expect(b.send).not.toHaveBeenCalled();
  });
  it("refuses active sessions and pending permissions", () => {
    expect(canReceive(dest)).toBe(true);
    for (const patch of [{ status: "running" }, { pendingPermissions: [{}] }, { backgroundWork: {count: 1} }, { archivedAt: "old" }])
      expect(canReceive({ ...dest, ...patch } as PaseoAgent)).toBe(false);
  });
  function prepare(source = src, target = dest) {
    const a = api(source), b = api(target);
    const route: Destination = { host: "B", cwd: win, agent: dest };
    const go = (to: Destination = route) => deliver({ api: a.client, host: "A", agent: src, revision: "one:8" }, b.client, to, "已核对交接稿", "key1");
    return { ...b, go };
  }
  it("only submits the reviewed draft, once, to an idle peer", async () => {
    const { send, create, go } = prepare();
    expect(await go()).toBe("d");
    expect(send).toHaveBeenCalledWith("已核对交接稿", { activeTurnBehavior: "steer", messageId: "key1" });
    expect(create).not.toHaveBeenCalled();
  });
  it("creates on the peer using only the chosen available provider and directory", async () => {
    const { create, send, go } = prepare();
    expect(await go({ host: "B", cwd: win, provider: "claude" })).toBe("created");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      cwd: win, config: { provider: "claude" }, idempotencyKey: "key1", prompt: "已核对交接稿",
    }));
    expect(send).not.toHaveBeenCalled();
    await expect(go({ host: "B", cwd: win, provider: "absent" })).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("fails closed if source, target, host, timeline or directory changes", async () => {
    for (const [source, target] of [[{ ...src, status: "running" }, dest], [src, { ...dest, cwd: "D:/other" }],
      [src, { ...dest, status: "running" }], [src, { ...dest, updatedAt: "later" }]] as [PaseoAgent,PaseoAgent][]) {
      const { go, send } = prepare(source, target);
      await expect(go()).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();
    }
    const { go, send } = prepare();
    await expect(go({ host: "A", cwd: win, agent: dest })).rejects.toThrow();
    refetch.mockResolvedValueOnce({ entries, epoch: "two", window: { nextSeq: 8 } });
    await expect(go()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
