/**
 * Helpers for recognizing and extracting local `.html`/`.htm` file paths from
 * chat Markdown (such as trailing file lists or `file://` links) so mobile
 * Paseo can offer one-tap full-screen E2EE HTML previews.
 */

export interface HtmlFileLink {
  path: string;
  name: string;
}

function stripLineSelector(raw: string): string {
  return raw.trim().replace(/(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)$/, "");
}

function normalizeLocalHtmlCandidate(raw: string): string | null {
  const trimmed = raw.trim().replace(/^<|>$/g, "");
  if (!trimmed) return null;
  if (/^(?:https?|mailto|paseo|javascript|data|blob):/i.test(trimmed)) return null;

  let path = trimmed;
  if (/^file:\/\//i.test(path)) {
    path = path.replace(/^file:\/\/(?:localhost)?/i, "");
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep raw path when percent encoding is malformed.
    }
  }
  path = stripLineSelector(path).split(/[?#]/, 1)[0] ?? "";
  if (path.startsWith("//")) return null;
  if (!/\.html?$/i.test(path)) return null;
  if (!/^(?:\/|[a-zA-Z]:[\\/])/.test(path)) return null;
  return path;
}

export function isHtmlFilePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(?:https?|mailto|paseo|javascript|data|blob):/i.test(trimmed)) return false;
  const cleaned = stripLineSelector(trimmed).split(/[?#]/, 1)[0] ?? "";
  return /\.html?$/i.test(cleaned);
}

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Extracts deduplicated local `.html`/`.htm` paths mentioned in Markdown links
 * (`[text](file:///...html)` / `[text](/abs/...html)`) or inline code / bare
 * absolute paths. Ignores HTTP(S) URLs.
 */
export function extractHtmlFilePaths(markdown: string): HtmlFileLink[] {
  if (!markdown || !/\.html?\b/i.test(markdown)) return [];
  const seen = new Set<string>();
  const out: HtmlFileLink[] = [];

  const add = (raw: string) => {
    const normalized = normalizeLocalHtmlCandidate(raw);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push({ path: normalized, name: basenameOf(normalized) });
  };

  // 1. Markdown links: [label](target)
  const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g;
  for (let m = linkRe.exec(markdown); m !== null; m = linkRe.exec(markdown)) {
    if (m[1]) add(m[1]);
  }

  // 2. Inline code paths: `/abs/path/report.html` or `file:///...html`
  const codeRe = /`([^`\n]+?\.html?(?:[#?:][^`\n]*)?)`/gi;
  for (let m = codeRe.exec(markdown); m !== null; m = codeRe.exec(markdown)) {
    if (m[1]) add(m[1]);
  }

  // 3. Bare absolute Unix paths on bullets or prose lines (e.g. "- /Users/.../report.html")
  const bareRe = /(?:^|[\s(（:：])(\/(?!\/)[^\s`'"<>()（）]+?\.html?)(?=$|[\s)）,:：;；。，])/gi;
  for (let m = bareRe.exec(markdown); m !== null; m = bareRe.exec(markdown)) {
    if (m[1]) add(m[1]);
  }

  return out;
}
