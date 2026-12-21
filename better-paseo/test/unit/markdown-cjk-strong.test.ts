import { describe, expect, it } from "vitest";
import { lexBlock } from "../../client/components/markdown/lex";

type Inline = { type: string; raw: string; text?: string; tokens?: Inline[] };

function inline(source: string, codex = true): Inline[] {
  const paragraph = lexBlock(source, false, codex)[0] as unknown as Inline;
  expect(paragraph.type).toBe("paragraph");
  return paragraph.tokens ?? [];
}

function collectByType(tokens: readonly Inline[], type: string): Inline[] {
  return tokens.flatMap((token) => [
    ...(token.type === type ? [token] : []),
    ...collectByType(token.tokens ?? [], type),
  ]);
}

function plainText(tokens: readonly Inline[]): string {
  return tokens.map((token) => (token.tokens ? plainText(token.tokens) : token.text ?? token.raw)).join("");
}

describe("CJK punctuation before a closing strong delimiter", () => {
  it("bolds the reported sentence where the closing ** follows a full stop", () => {
    const source = "**滨江铂金岛最突出。**安全触板被拆、机械锁被拆，两项极高风险各涉及40台，均写“未完成”。";
    const strong = collectByType(inline(source), "strong");
    expect(strong).toHaveLength(1);
    expect(plainText(strong[0]!.tokens ?? [])).toBe("滨江铂金岛最突出。");
    expect(plainText(inline(source))).toBe("滨江铂金岛最突出。安全触板被拆、机械锁被拆，两项极高风险各涉及40台，均写“未完成”。");
  });

  it.each([
    ["full-width colon", "**重点：**后续说明", "重点："],
    ["Chinese comma", "**第一，**第二", "第一，"],
    ["corner brackets", "**「维保护栏」**方案", "「维保护栏」"],
    ["parentheses", "**完成（含备注）。**然后", "完成（含备注）。"],
    ["underscore marker", "__重要。__继续", "重要。"],
    ["with inline code", "**用 `pseo-view` 说明。**后面", "用 pseo-view 说明。"],
  ])("bolds %s", (_name, source, expected) => {
    const tokens = inline(source);
    const strong = collectByType(tokens, "strong");
    expect(strong).toHaveLength(1);
    expect(plainText(strong[0]!.tokens ?? [])).toBe(expected);
  });

  it("leaves ASCII punctuation + letter to CommonMark", () => {
    const tokens = inline("**word.**next");
    expect(collectByType(tokens, "strong")).toEqual([]);
    expect(plainText(tokens)).toBe("**word.**next");
  });

  it("keeps ordinary bold, nested emphasis, multiple spans and escapes working", () => {
    const normal = inline("**重点**。后续");
    expect(collectByType(normal, "strong")).toHaveLength(1);
    expect(plainText(normal)).toBe("重点。后续");

    const two = inline("**甲。**一 **乙。**二");
    expect(collectByType(two, "strong")).toHaveLength(2);

    const nested = inline("**粗体 *斜体* 结尾**");
    expect(collectByType(nested, "strong")).toHaveLength(1);
    expect(collectByType(nested, "em")).toHaveLength(1);

    const escaped = inline("**不是粗体\\**后续");
    expect(collectByType(escaped, "strong")).toEqual([]);

    const code = inline("`**代码。**后面`");
    expect(collectByType(code, "strong")).toEqual([]);
    expect(collectByType(code, "codespan").map((token) => token.text)).toEqual(["**代码。**后面"]);
  });

  it("works when codex directives are off", () => {
    const source = "**滨江铂金岛最突出。**安全触板";
    const strong = collectByType(inline(source, false), "strong");
    expect(strong).toHaveLength(1);
    expect(plainText(strong[0]!.tokens ?? [])).toBe("滨江铂金岛最突出。");
  });
});
