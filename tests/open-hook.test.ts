/**
 * The plugin must never write to `appendSystemPrompt`. View discovery happens through the
 * synced SKILL.md and the `show_view` tool description only. This test pins that contract.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { DEFAULT_SETTINGS, type GraphTablesSettings } from "../shared/settings";

const tempDirs: string[] = [];
const originalHome = process.env.HOME;

type OpenHook = (
  payload: { request: Record<string, unknown> },
  context: Record<string, unknown>,
) => Promise<Record<string, unknown> | undefined>;

async function mountPlugin(
  overrides: Partial<GraphTablesSettings> = {},
): Promise<{ openHook: OpenHook }> {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-gt-hook-test-"));
  tempDirs.push(home);
  process.env.HOME = home;

  let openHook: OpenHook | undefined;
  const server = {
    registerSettings: () => ({
      read: async () => ({
        status: "ready" as const,
        revision: "test",
        values: { ...DEFAULT_SETTINGS, installGlobalSkills: false, ...overrides },
      }),
      subscribe: () => () => {},
    }),
    handle: () => {},
    addHook: (name: string, handler: OpenHook) => {
      if (name === "agent.open.before") openHook = handler;
      return () => {};
    },
  };

  contribute(server as never);
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (!openHook) throw new Error("agent.open.before hook was not registered");
  return { openHook: openHook as OpenHook };
}

function interactiveRequest() {
  return {
    agentId: "agent-1",
    purpose: "interactive" as const,
    background: false,
    tools: [] as unknown[],
    appendSystemPrompt: undefined as string[] | undefined,
  };
}

beforeEach(() => {
  delete process.env.HOME;
});

afterEach(async () => {
  process.env.HOME = originalHome;
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("agent.open.before", () => {
  it("attaches show_view without touching the system prompt", async () => {
    const { openHook } = await mountPlugin();
    const request = interactiveRequest();
    const result = (await openHook({ request }, {})) as {
      tools: { name: string }[];
      appendSystemPrompt?: string[];
    };

    expect(result).toBeDefined();
    expect(result.appendSystemPrompt).toBeUndefined();
    expect(result.tools.map((tool) => tool.name)).toEqual(["show_view"]);
  });

  it("keeps an existing appendSystemPrompt untouched", async () => {
    const { openHook } = await mountPlugin();
    const request = { ...interactiveRequest(), appendSystemPrompt: ["existing instructions"] };
    const result = (await openHook({ request }, {})) as { appendSystemPrompt?: string[] };

    expect(result.appendSystemPrompt).toEqual(["existing instructions"]);
  });

  it("does nothing when the tool switch is off", async () => {
    const { openHook } = await mountPlugin({ enableShowViewTool: false });
    expect(await openHook({ request: interactiveRequest() }, {})).toBeUndefined();
  });

  it("skips background and non-interactive sessions", async () => {
    const { openHook } = await mountPlugin();
    const background = { ...interactiveRequest(), background: true };
    const plan = { ...interactiveRequest(), purpose: "plan" as const };

    expect(await openHook({ request: background }, {})).toBeUndefined();
    expect(await openHook({ request: plan }, {})).toBeUndefined();
  });
});
