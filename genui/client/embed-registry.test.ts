import { afterEach, describe, expect, it } from "vitest";
import { GENUI_FENCE_EMBED_GLOBAL, publishGenUiEmbed, type GenUiFenceEmbedApi } from "./embed-registry";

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
