/**
 * Inline Markdown for table cells and other compact surfaces.
 *
 * Agent replies carry `` `code` ``, `**bold**`, `[label](url)` and `~~strike~~` inside
 * individual cells. Paseo's `<Markdown>` cannot be used per cell, so this module splits a
 * cell string into styled spans that the renderers draw with nested `<Text>`.
 *
 * Supported (top-level, non-nested): code spans, links, `***bold italic***`, `**bold**`,
 * `__bold__`, `*italic*`, `_italic_`, `~~strike~~`, and backslash escapes. Text without
 * markers collapses into a single `text` span, so plain cells keep their current output.
 */

export type InlineSpanKind =
  | "text"
  | "code"
  | "bold"
  | "italic"
  | "boldItalic"
  | "strike"
  | "link";

export interface InlineSpan {
  kind: InlineSpanKind;
  text: string;
  /** Present on `link` spans: the raw target, unescaped. */
  href?: string;
}

const CODE_RE = /(?<!`)(`+)([\s\S]*?)\1(?!`)/g;
const LINK_RE = /\[([^\]\n]*)\]\(([^()\s]+)\)/g;
const EMPHASIS_RE =
  /\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|~~([^~\n]+)~~|_([^_\n]+)_/g;
const ESCAPE_RE = /\\([\\`*_[\]()~])/g;

const MAX_CACHE = 4000;
const cache = new Map<string, InlineSpan[]>();

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9]/.test(char);
}

function unescape(value: string): string {
  return value.replace(ESCAPE_RE, "$1");
}

function pushSpan(spans: InlineSpan[], span: InlineSpan): void {
  // Backslash escapes only apply to rendered text; code spans stay literal.
  const text = span.kind === "code" ? span.text : unescape(span.text);
  if (!text) return;
  const prev = spans[spans.length - 1];
  if (prev && prev.kind === span.kind && !span.href && !prev.href) {
    prev.text += text;
    return;
  }
  spans.push({ ...span, text });
}

function emphasisKind(match: RegExpExecArray): InlineSpanKind | null {
  if (match[1] !== undefined) return "boldItalic";
  if (match[2] !== undefined) return "bold";
  if (match[3] !== undefined) return "bold";
  if (match[4] !== undefined) return "italic";
  if (match[5] !== undefined) return "strike";
  if (match[6] !== undefined) return "italic";
  return null;
}

function emphasisText(match: RegExpExecArray): string {
  return match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? "";
}

/** Split a plain run on emphasis markers. `_x_` only counts outside snake_case words. */
function splitEmphasis(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let cursor = 0;
  EMPHASIS_RE.lastIndex = 0;
  let match = EMPHASIS_RE.exec(text);

  while (match) {
    const start = match.index;
    const end = start + match[0].length;
    const kind = emphasisKind(match);

    // `_italic_` must not fire inside identifiers such as `snake_case_name`.
    const underscoreForm = match[6] !== undefined;
    const valid =
      kind !== null &&
      (!underscoreForm ||
        (!isWordChar(text[start - 1]) && !isWordChar(text[end])));

    if (valid && kind) {
      if (start > cursor) pushSpan(spans, { kind: "text", text: text.slice(cursor, start) });
      pushSpan(spans, { kind, text: emphasisText(match) });
      cursor = end;
    }

    match = EMPHASIS_RE.exec(text);
  }

  if (cursor < text.length) pushSpan(spans, { kind: "text", text: text.slice(cursor) });
  return spans;
}

function splitLinks(text: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let cursor = 0;
  LINK_RE.lastIndex = 0;
  let match = LINK_RE.exec(text);

  while (match) {
    const start = match.index;
    const end = start + match[0].length;
    if (start > cursor) spans.push(...splitEmphasis(text.slice(cursor, start)));
    pushSpan(spans, {
      kind: "link",
      text: match[1].trim() || match[2],
      href: match[2],
    });
    cursor = end;
    match = LINK_RE.exec(text);
  }

  if (cursor < text.length) spans.push(...splitEmphasis(text.slice(cursor)));
  return spans;
}

function parseInlineMarkdownUncached(source: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let cursor = 0;
  CODE_RE.lastIndex = 0;
  let match = CODE_RE.exec(source);

  while (match) {
    const start = match.index;
    const end = start + match[0].length;
    if (start > cursor) spans.push(...splitLinks(source.slice(cursor, start)));
    // GitHub strips one space on each side when both are present.
    const body = /^ .* $/.test(match[2]) ? match[2].slice(1, -1) : match[2];
    pushSpan(spans, { kind: "code", text: body });
    cursor = end;
    match = CODE_RE.exec(source);
  }

  if (cursor < source.length) spans.push(...splitLinks(source.slice(cursor)));
  return spans;
}

/** Parse one cell string into spans. Results are cached by input. */
export function parseInlineMarkdown(source: string): InlineSpan[] {
  if (!source) return [];
  const cached = cache.get(source);
  if (cached) return cached;

  const spans = parseInlineMarkdownUncached(source);
  if (cache.size >= MAX_CACHE) cache.clear();
  cache.set(source, spans);
  return spans;
}

/** Flatten spans back to the plain text a user would read (drops markers, keeps labels). */
export function inlineMarkdownToPlainText(source: string): string {
  return parseInlineMarkdown(source)
    .map((span) => span.text)
    .join("");
}

/** True when a cell contains something the spans would render differently than raw text. */
export function hasInlineMarkdown(source: string): boolean {
  return parseInlineMarkdown(source).some((span) => span.kind !== "text");
}

/** Schemes allowed to open from a link span. */
export function isOpenableHref(href: string): boolean {
  return /^(?:https?:\/\/|file:\/\/|mailto:)/i.test(href);
}

export { unescape as unescapeInlineMarkdown };
