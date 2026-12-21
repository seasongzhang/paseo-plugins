import type { PluginTimelineItem } from "@getpaseo/plugin";
import { findFences } from "./fallback";

export const GENUI_BLOCK_KIND = "genui-block";
export const GENUI_TEXT_KIND = "genui-text";

export type MessageSegment =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "fence";
      readonly language: "ui" | "app";
      readonly code: string;
      readonly complete: boolean;
      readonly fenceIndex: number;
    };

export function segmentMessage(text: string, phase: "streaming" | "complete"): MessageSegment[] {
  const lines = text.split("\n");
  const allFences = findFences(lines);
  const uiFences = allFences.filter((fence) => fence.language === "ui" || fence.language === "app");
  if (uiFences.length === 0) return [{ kind: "text", text }];

  const segments: MessageSegment[] = [];
  let cursor = 0;
  let fenceIndex = 0;
  for (const fence of uiFences) {
    if (fence.open > cursor) {
      const prose = lines.slice(cursor, fence.open).join("\n").trim();
      if (prose !== "") segments.push({ kind: "text", text: prose });
    }
    const language = fence.language === "app" ? "app" : "ui";
    segments.push({
      kind: "fence",
      language,
      code: fence.body,
      complete: fence.closed,
      fenceIndex: fenceIndex++,
    });
    cursor = fence.close + 1;
  }
  if (cursor < lines.length) {
    const tail = lines.slice(cursor).join("\n").trim();
    if (tail !== "") segments.push({ kind: "text", text: tail });
  }
  return segments;
}

const GRAPH_TABLES_FENCE_KINDS = new Set<string>([
  "paseo-view",
  "beluga-view",
  "paseo-graph",
  "beluga-graph",
]);
const GRAPH_TABLES_TOKEN_LINE = /^\s*<<(?:paseo-)?view:([A-Za-z0-9_-]+)>>\s*$/;

/**
 * Paseo gives an assistant_message to the first timeline transformer that
 * claims it. agent-graph-tables owns messages with paseo-view / paseo-graph
 * fences (or a standalone view token); when such a signal comes before the
 * first ```ui/```app fence, yield so this plugin does not swallow the view
 * block. If the ```ui fence comes first, genui owns the message instead —
 * the first fence decides the owner, independent of plugin load order.
 */
export function graphTablesClaimsFirst(text: string): boolean {
  const lines = text.split("\n");
  const fences = findFences(lines);
  const firstGenui = fences.find((fence) => fence.language === "ui" || fence.language === "app");
  if (firstGenui === undefined) return false;

  let firstGraph: number | null = null;
  for (const fence of fences) {
    if (!GRAPH_TABLES_FENCE_KINDS.has(fence.language)) continue;
    if (firstGraph === null || fence.open < firstGraph) firstGraph = fence.open;
  }
  let fenceIndex = 0;
  for (let i = 0; i < lines.length; i += 1) {
    while (fenceIndex < fences.length && fences[fenceIndex].close < i) fenceIndex += 1;
    const fence = fences[fenceIndex];
    if (fence !== undefined && fence.open <= i && i <= fence.close) continue;
    if (GRAPH_TABLES_TOKEN_LINE.test(lines[i])) {
      if (firstGraph === null || i < firstGraph) firstGraph = i;
      break;
    }
  }
  return firstGraph !== null && firstGraph < firstGenui.open;
}

export function splitTimelineMessage(
  text: string,
  phase: "streaming" | "complete",
  messageId?: string,
): { items: PluginTimelineItem[] } | undefined {
  if (graphTablesClaimsFirst(text)) return undefined;
  const segments = segmentMessage(text, phase);
  if (!segments.some((segment) => segment.kind === "fence")) return undefined;

  const items: PluginTimelineItem[] = [];
  segments.forEach((segment) => {
    if (segment.kind === "fence") {
      items.push({
        type: "plugin",
        kind: GENUI_BLOCK_KIND,
        version: 1,
        data: {
          language: segment.language,
          code: segment.code,
          complete: segment.complete,
          fenceIndex: segment.fenceIndex,
          ...(messageId ? { messageId } : {}),
        },
      });
    } else {
      items.push({
        type: "plugin",
        kind: GENUI_TEXT_KIND,
        version: 1,
        data: { text: segment.text, phase },
      });
    }
  });
  return { items };
}
