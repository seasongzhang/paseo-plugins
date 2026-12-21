import { describe, expect, it } from "vitest";
import {
  hasInlineMarkdown,
  inlineMarkdownToPlainText,
  isOpenableHref,
  parseInlineMarkdown,
} from "../shared/inline-markdown";

describe("inline markdown spans", () => {
  it("keeps plain text as one span", () => {
    expect(parseInlineMarkdown("Just words 42")).toEqual([{ kind: "text", text: "Just words 42" }]);
    expect(parseInlineMarkdown("")).toEqual([]);
  });

  it("renders code spans around paths and identifiers", () => {
    expect(parseInlineMarkdown("`disk_media`/`arch`")).toEqual([
      { kind: "code", text: "disk_media" },
      { kind: "text", text: "/" },
      { kind: "code", text: "arch" },
    ]);
    expect(parseInlineMarkdown("``double``")).toEqual([
      { kind: "code", text: "double" },
    ]);
    expect(parseInlineMarkdown("``a `b` c``")).toEqual([
      { kind: "code", text: "a `b` c" },
    ]);
  });

  it("keeps markdown inside code spans literal", () => {
    expect(parseInlineMarkdown("`a **b** c`")).toEqual([
      { kind: "code", text: "a **b** c" },
    ]);
  });

  it("parses links with their target", () => {
    expect(parseInlineMarkdown("see [report](file:///tmp/a.md) now")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", text: "report", href: "file:///tmp/a.md" },
      { kind: "text", text: " now" },
    ]);
  });

  it("parses emphasis variants", () => {
    expect(parseInlineMarkdown("**bold**")).toEqual([{ kind: "bold", text: "bold" }]);
    expect(parseInlineMarkdown("***both***")).toEqual([{ kind: "boldItalic", text: "both" }]);
    expect(parseInlineMarkdown("*soft*")).toEqual([{ kind: "italic", text: "soft" }]);
    expect(parseInlineMarkdown("~~old~~")).toEqual([{ kind: "strike", text: "old" }]);
    expect(parseInlineMarkdown("__strong__")).toEqual([{ kind: "bold", text: "strong" }]);
  });

  it("does not italicise snake_case identifiers", () => {
    expect(parseInlineMarkdown("gpu_model_name")).toEqual([
      { kind: "text", text: "gpu_model_name" },
    ]);
    expect(parseInlineMarkdown("a _real_ italic")).toEqual([
      { kind: "text", text: "a " },
      { kind: "italic", text: "real" },
      { kind: "text", text: " italic" },
    ]);
  });

  it("leaves unterminated markers literal", () => {
    expect(parseInlineMarkdown("**bold")).toEqual([{ kind: "text", text: "**bold" }]);
    expect(parseInlineMarkdown("`nope")).toEqual([{ kind: "text", text: "`nope" }]);
  });

  it("honours backslash escapes", () => {
    expect(parseInlineMarkdown("2 \\* 3 = 6")).toEqual([{ kind: "text", text: "2 * 3 = 6" }]);
  });

  it("exports plain text and detection helpers", () => {
    expect(inlineMarkdownToPlainText("`a` **b** [c](https://x.dev)")).toBe("a b c");
    expect(hasInlineMarkdown("`a`")).toBe(true);
    expect(hasInlineMarkdown("plain")).toBe(false);
  });

  it("only opens supported href schemes", () => {
    expect(isOpenableHref("https://x.dev")).toBe(true);
    expect(isOpenableHref("file:///tmp/a.md")).toBe(true);
    expect(isOpenableHref("mailto:a@b.c")).toBe(true);
    expect(isOpenableHref("javascript:alert(1)")).toBe(false);
  });
});
