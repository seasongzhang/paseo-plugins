import { createContext, useContext, type ComponentType } from "react";
import type { PluginTheme } from "@getpaseo/plugin";

/**
 * genui publishes this property on globalThis from its client entry (see
 * genui/client/embed-registry.ts). It is absent when genui is disabled or not
 * installed, and the details then draw a ```ui/```app fence as plain code.
 */
export const GENUI_FENCE_EMBED_GLOBAL = "__paseo_genui_fence_embed_v1";

export type GenUiFenceLanguage = "ui" | "app";

const GENUI_FENCE_LANGUAGES: Record<string, GenUiFenceLanguage> = { ui: "ui", app: "app" };

/** "ui"/"app" (case-insensitive, the fence's first info word) when the fence is a genui block. */
export function genuiFenceLanguage(language: string): GenUiFenceLanguage | null {
  return GENUI_FENCE_LANGUAGES[language.toLowerCase()] ?? null;
}

export interface GenUiFenceEmbedProps {
  code: string;
  language: GenUiFenceLanguage;
  complete: boolean;
  agentId: string;
  stateKey: string;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
  send(text: string): Promise<void>;
}

interface GenUiFenceEmbedApi {
  apiVersion?: number;
  Fence?: ComponentType<GenUiFenceEmbedProps>;
}

/** genui's live renderer, when a compatible genui published one. */
export function genuiFenceEmbed(): ComponentType<GenUiFenceEmbedProps> | null {
  const api = (globalThis as unknown as Record<string, unknown>)[GENUI_FENCE_EMBED_GLOBAL] as
    | GenUiFenceEmbedApi
    | undefined;
  return api?.apiVersion === 1 && typeof api.Fence === "function" ? api.Fence : null;
}

/** What a reply's ```ui/```app fences need to render live in the Tasks details. */
export interface GenUiEmbedScope {
  agentId: string;
  /** Tells replies of one agent apart (the reply's timestamp) so their controls keep separate state. */
  stateKeyPrefix: string;
  theme: PluginTheme;
  compact: boolean;
  send(text: string): Promise<void>;
}

/**
 * Set around the Tasks details' last-reply Markdown: its ```ui/```app fences then
 * render with genui, the way the reply does in the chat. Absent elsewhere.
 */
export const GenUiEmbedContext = createContext<GenUiEmbedScope | null>(null);

export function useGenUiEmbedScope(): GenUiEmbedScope | null {
  return useContext(GenUiEmbedContext);
}

/** Stable per fence content: the state key genui keeps a block's inputs under. */
export function genuiStateKey(
  scope: Pick<GenUiEmbedScope, "agentId" | "stateKeyPrefix">,
  code: string,
  language: GenUiFenceLanguage,
): string {
  let hash = 2166136261;
  for (let index = 0; index < code.length; index += 1) {
    hash ^= code.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `paseo.genui:${scope.agentId}:${scope.stateKeyPrefix}:${language}:${(hash >>> 0).toString(36)}`;
}
