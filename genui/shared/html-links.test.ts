import { expect, it } from "vitest";
import { extractHtmlFilePaths, isHtmlFilePath } from "./html-links";

it("recognizes local HTML paths and ignores HTTP(S) URLs", () => {
  expect(isHtmlFilePath("/workspace/demo/report.html")).toBe(true);
  expect(isHtmlFilePath("file:///workspace/demo/a.HTM#L1")).toBe(true);
  expect(isHtmlFilePath("https://example.com/report.html")).toBe(false);
  expect(isHtmlFilePath("/workspace/demo/notes.md")).toBe(false);
});

it("extracts deduplicated local HTML paths from markdown links, inline code, and bare paths", () => {
  const md = [
    "已完成新版演示稿：",
    "- [2026汇报.html](file:///workspace/demo/09_%E6%B1%87%E6%8A%A5/2026%E6%B1%87%E6%8A%A5.html#L10)",
    "- 重复链接：`/workspace/demo/09_汇报/2026汇报.html`",
    "- 另一份：/workspace/demo/data/overview.htm",
    "- 网页链接忽略：[文档](https://example.com/page.html)",
    "- 非 HTML 忽略：[说明](file:///workspace/demo/README.md)",
  ].join("\n");

  expect(extractHtmlFilePaths(md)).toEqual([
    { path: "/workspace/demo/09_汇报/2026汇报.html", name: "2026汇报.html" },
    { path: "/workspace/demo/data/overview.htm", name: "overview.htm" },
  ]);
});
