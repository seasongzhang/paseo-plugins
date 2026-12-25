import { afterEach, describe, expect, it } from "vitest";
import { GENUI_FENCE_EMBED_GLOBAL, publishGenUiEmbed, publishTimelineEmbed, registerHostEmbed, type GenUiFenceEmbedApi } from "./embed-registry";

function fakeApi(): GenUiFenceEmbedApi {
  return { apiVersion: 1, Fence: () => null };
}

afterEach(() => {
  delete (globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL];
});

describe("genui fence embed registry", () => {
  it("publishes the embed API on globalThis for an embedding plugin", () => {
    const api = fakeApi();
    publishGenUiEmbed(api);
    expect((globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL]).toBe(api);
  });

  it("removes the API on cleanup only while it is still the published one", () => {
    const first = fakeApi();
    const unpublishFirst = publishGenUiEmbed(first);
    const second = fakeApi();
    publishGenUiEmbed(second);
    unpublishFirst();
    expect((globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL]).toBe(second);
  });
});

it("keeps each host's renderer separate across reload and late cleanup", () => {
  const hosts = new Map<string, GenUiFenceEmbedApi>();
  const seen: number[] = [];
  const registry = { hosts, listeners: new Set([() => { seen.push(hosts.size); }]) };
  const first = fakeApi(), second = fakeApi(), updated = fakeApi();
  const remove = registerHostEmbed(registry, "one", first);
  const removeTwo = registerHostEmbed(registry, "two", second);
  const removeNew = registerHostEmbed(registry, "one", updated);
  remove();
  expect(hosts.get("one")).toBe(updated);
  expect(hosts.get("two")).toBe(second);
  removeTwo();
  removeNew();
  expect(seen).toEqual([1, 2, 2, 1, 0]);
});

it("does not republish a stopped installation after host lookup finishes", async () => {
  const holder = globalThis as typeof globalThis & {
    __paseo_genui_host_embeds_v1?: { hosts: Map<string, GenUiFenceEmbedApi> };
  };
  const stopped = publishTimelineEmbed(fakeApi(), async () => "old");
  stopped();
  const live = fakeApi();
  const remove = publishTimelineEmbed(live, async () => "live");
  await Promise.resolve();
  const hosts = holder.__paseo_genui_host_embeds_v1?.hosts;
  expect(hosts?.has("old")).toBe(false);
  expect(hosts?.get("live")).toBe(live);
  remove();
  expect(hosts?.size).toBe(0);
});
