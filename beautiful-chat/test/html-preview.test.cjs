const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { runInThisContext } = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relPath, mocks = {}) {
  const cache = new Map();
  function load(target) {
    const filename = resolve(__dirname, "..", target);
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const source = ts.transpileModule(readFileSync(filename, "utf8"), {
      fileName: filename,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const localRequire = (id) => {
      if (id in mocks) return mocks[id];
      if (id.startsWith(".")) {
        const base = resolve(dirname(filename), id);
        for (const suffix of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
          if (existsSync(base + suffix)) {
            return load(base + suffix);
          }
        }
      }
      return createRequire(filename)(id);
    };
    runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(
      localRequire,
      mod,
      mod.exports,
    );
    return mod.exports;
  }
  return load(relPath);
}

test("isHtmlPreviewPath allows only local .html/.htm paths and rejects URLs and non-HTML files", () => {
  const { isHtmlPreviewPath } = loadTs("shared/html-preview-rpc.ts", {
    "@getpaseo/plugin": { defineRpc: (x) => x },
  });

  for (const ok of [
    "/workspace/demo/report.html",
    "/workspace/demo/report.HTM",
    "file:///workspace/demo/%E6%8A%A5%E5%91%8A.html#L10",
    "docs/overview.html:12",
    "C:\\demo\\index.html?v=1",
  ]) {
    assert.equal(isHtmlPreviewPath(ok), true, ok);
  }

  for (const bad of [
    "https://example.com/report.html",
    "http://127.0.0.1:5186/report.html",
    "/workspace/demo/.env",
    "/workspace/demo/config.json",
    "/workspace/demo/notes.md",
    "/workspace/demo/script.sh",
    "",
  ]) {
    assert.equal(isHtmlPreviewPath(bad), false, bad);
  }
});

test("server file.html_preview strictly enforces .html/.htm allowlist and reads cross-workspace HTML", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-html-preview-"));
  try {
    const htmlFile = join(dir, "演示稿.html");
    const secretFile = join(dir, "secret.env");
    const badLink = join(dir, "trick.html");
    writeFileSync(htmlFile, "<!doctype html><html><body><h1>Demo</h1></body></html>", "utf8");
    writeFileSync(secretFile, "TOKEN=1234", "utf8");
    symlinkSync(secretFile, badLink);

    const handlers = new Map();
    const mod = loadTs("index.server.ts", {
      "@getpaseo/plugin": {
        defineRpc: (def) => def,
        defineSettings: (def) => def,
      },
      "./shared/settings": { presentationSettings: { name: "presentation" } },
      "@shikijs/core": {},
      "@shikijs/engine-javascript": {},
      "@shikijs/langs": {},
      "@shikijs/themes": {},
    });

    mod.default({
      handle(contract, fn) {
        handlers.set(contract.name, fn);
      },
      registerSettings: () => {},
      settings: { register: () => {} },
    });

    const handler = handlers.get("file.html_preview");
    assert.ok(handler, "file.html_preview handler must be registered");

    // Valid cross-workspace absolute HTML path via file:// URL with percent encoding
    const okRes = await handler({
      cwd: "/tmp",
      path: `file://${encodeURI(htmlFile)}#L5`,
    });
    assert.equal(okRes.error, null);
    assert.equal(okRes.name, "演示稿.html");
    assert.ok(okRes.html.includes("<h1>Demo</h1>"));

    // Non-HTML file rejected before reading
    const envRes = await handler({ cwd: dir, path: secretFile });
    assert.equal(envRes.html, null);
    assert.ok(envRes.error.includes(".html"));

    // Symlink named .html pointing to non-HTML .env rejected after realpath!
    const symRes = await handler({ cwd: dir, path: badLink });
    assert.equal(symRes.html, null);
    assert.ok(symRes.error.includes(".html"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("injectPreviewZoomScript embeds zoom/fit helper before </body> and bridge dispatches by hostId", () => {
  delete globalThis.__beautifulChatHtmlPreviewV1;
  const mod = loadTs("client/components/html-preview-modal.tsx", {
    "@getpaseo/plugin": { defineRpc: (x) => x },
    "@getpaseo/plugin/client": { useRpc: () => async () => ({}) },
    "@getpaseo/plugin/client/ui": {},
    "react-native": {
      Modal: "Modal",
      Platform: { OS: "android" },
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { hairlineWidth: 1 },
      Text: "Text",
      View: "View",
    },
  });

  const injected = mod.injectPreviewZoomScript("<html><body><p>hi</p></body></html>");
  assert.ok(injected.includes("bc-html-zoom"));
  assert.ok(injected.indexOf("bc-html-zoom") < injected.lastIndexOf("</body>"));

  // Register mock host handlers on the global bridge
  const received = [];
  globalThis.__beautifulChatHtmlPreviewV1 = {
    apiVersion: 1,
    hosts: new Map([["srv_1", (req) => received.push(req)]]),
    fallback: null,
  };
  assert.equal(mod.openCrossPluginHtmlPreview("srv_1", "/workspace/demo/report.html", "/workspace/paw"), true);
  assert.equal(mod.openCrossPluginHtmlPreview("srv_1", "/workspace/demo/notes.md", "/workspace/paw"), false);
  assert.deepEqual(received, [{ path: "/workspace/demo/report.html", cwd: "/workspace/paw" }]);
});
