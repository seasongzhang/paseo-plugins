import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { stripSelector } from "./file-rpc";

/** Matches better-paseo's HTML file panel limit (20 MiB). */
export const MAX_HTML_PREVIEW_BYTES = 20 * 1024 * 1024;

/**
 * Returns true only for local `.html` / `.htm` file paths (ignoring web URLs,
 * line selectors `#L10` / `:10`, and query strings).
 */
export function isHtmlPreviewPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(?:https?|mailto|paseo|javascript|data|blob):/i.test(trimmed)) return false;
  const withoutFileScheme = /^file:\/\//i.test(trimmed)
    ? trimmed.replace(/^file:\/\/(?:localhost)?/i, "")
    : trimmed;
  const cleaned = stripSelector(withoutFileScheme).split(/[?#]/, 1)[0] ?? "";
  return /\.html?$/i.test(cleaned);
}

/**
 * Reads a local `.html`/`.htm` file over Paseo's native E2EE daemon RPC so
 * mobile clients (and cross-workspace chats) can render full-screen previews
 * without exposing any public HTTP server.
 */
export const htmlPreviewRpc = defineRpc({
  name: "file.html_preview",
  input: z.object({
    cwd: z.string(),
    path: z.string(),
  }),
  output: z.object({
    html: z.string().nullable(),
    path: z.string().nullable(),
    name: z.string().nullable(),
    bytes: z.number().nullable(),
    error: z.string().nullable(),
  }),
});
