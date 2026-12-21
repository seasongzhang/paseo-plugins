/**
 * CJK-friendly `**strong**` / `__strong__`.
 *
 * CommonMark will not close emphasis when the closing delimiter follows
 * punctuation and the next character is a letter:
 *
 *   **滨江铂金岛最突出。**安全触板……
 *
 * The closing `**` is preceded by `。` (punctuation) and followed by `安` (a
 * letter), so marked leaves the markers as literal text. Chinese prose writes
 * this constantly.
 *
 * This inline extension runs before marked's own emStrong tokenizer and only
 * takes the case marked rejects: punctuation right before the closing
 * delimiter and a CJK letter right after it. Everything else — including
 * ASCII `**word.**next` — keeps CommonMark's flanking rule.
 */
import type { Token, TokenizerThis } from "../../vendor/marked";

const PUNCTUATION = /[\p{P}\p{S}]/u;
const CJK_LETTER =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;

function isPunctuation(ch: string | undefined): boolean {
  return ch !== undefined && PUNCTUATION.test(ch);
}

function isCjkLetter(ch: string | undefined): boolean {
  return ch !== undefined && CJK_LETTER.test(ch);
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src[i] === "\\"; i -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

export function cjkStrongTokenizer(this: TokenizerThis, src: string): Token | undefined {
  if (!src.startsWith("**") && !src.startsWith("__")) return undefined;
  const marker = src.slice(0, 2);
  const first = src[2];
  if (first === undefined || first === marker[0] || /\s/.test(first)) return undefined;

  let searchFrom = 2;
  while (searchFrom < src.length) {
    const close = src.indexOf(marker, searchFrom);
    if (close === -1) return undefined;
    if (isEscaped(src, close)) {
      searchFrom = close + 2;
      continue;
    }
    const before = src[close - 1];
    const after = src[close + 2];
    if (before === undefined || /\s/.test(before)) {
      searchFrom = close + 2;
      continue;
    }
    if (isPunctuation(before) && isCjkLetter(after)) {
      const raw = src.slice(0, close + 2);
      const text = raw.slice(2, -2);
      if (!text.trim()) return undefined;
      return { type: "strong", raw, text, tokens: this.lexer.inlineTokens(text) } as unknown as Token;
    }
    searchFrom = close + 2;
  }
  return undefined;
}
