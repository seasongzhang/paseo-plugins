import type { ComponentType } from "react";
import type { PluginTheme } from "@getpaseo/plugin";

/**
 * Global property genui's client entry publishes so another plugin (better-paseo's
 * Tasks details) can draw a reply's ```ui/```app fences with genui's own renderer.
 * Only one property name and one shape: the embedder checks `apiVersion` and
 * falls back to plain Markdown when genui is absent or newer than it knows.
 */
export const GENUI_FENCE_EMBED_GLOBAL = "__paseo_genui_fence_embed_v1";

export interface GenUiFenceEmbedProps {
  code: string;
  language: "ui" | "app";
  complete: boolean;
  agentId: string;
  stateKey: string;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
  send(text: string): Promise<void>;
}

export interface GenUiFenceEmbedApi {
  apiVersion: 1;
  Fence: ComponentType<GenUiFenceEmbedProps>;
}

/** Returns a cleanup that removes the property only while it still holds this API. */
export function publishGenUiEmbed(api: GenUiFenceEmbedApi): () => void {
  const holder = globalThis as unknown as Record<string, unknown>;
  holder[GENUI_FENCE_EMBED_GLOBAL] = api;
  return () => {
    if (holder[GENUI_FENCE_EMBED_GLOBAL] === api) delete holder[GENUI_FENCE_EMBED_GLOBAL];
  };
}

// The desktop may display two daemons at once. Each Fence closes over the
// publishing installation's RPC, so timeline consumers must match the host.
interface HostEmbeds {
  hosts: Map<string, GenUiFenceEmbedApi>;
  listeners: Set<() => void>;
}

export function registerHostEmbed(registry: HostEmbeds, hostId: string, api: GenUiFenceEmbedApi) {
  registry.hosts.set(hostId, api);
  registry.listeners.forEach(notify => notify());
  return () => {
    if (registry.hosts.get(hostId) !== api) return;
    registry.hosts.delete(hostId);
    registry.listeners.forEach(notify => notify());
  };
}

export function publishTimelineEmbed(api: GenUiFenceEmbedApi, getHost: () => Promise<string>) {
  const holder = globalThis as typeof globalThis & { __paseo_genui_host_embeds_v1?: HostEmbeds };
  const registry: HostEmbeds = holder.__paseo_genui_host_embeds_v1 ??= { hosts: new Map(), listeners: new Set() };
  let stopped = false;
  let remove: (() => void) | undefined;
  void getHost().then(hostId => {
    if (!stopped && hostId) remove = registerHostEmbed(registry, hostId, api);
  }).catch(() => {
    // Hosts without the directory API retain the Markdown fallback.
  });
  return () => {
    stopped = true;
    remove?.();
  };
}
