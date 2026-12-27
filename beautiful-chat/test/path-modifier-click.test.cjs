const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { resolve, dirname } = require("node:path");
const { runInThisContext } = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

function loadTs(relPath, mocks = {}, globals = {}) {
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
        for (const ext of [".ts", ".tsx"]) {
          try {
            readFileSync(base + ext, "utf8");
            return load(base + ext);
          } catch {
            // Try next extension.
          }
        }
        return new Proxy({}, { get: (_, key) => key });
      }
      return createRequire(filename)(id);
    };
    const keys = Object.keys(globals);
    const values = keys.map((k) => globals[k]);
    runInThisContext(
      `(function(require,module,exports${keys.length ? "," + keys.join(",") : ""}){${source}\n})`,
      { filename },
    )(localRequire, mod, mod.exports, ...values);
    return mod.exports;
  }
  return load(relPath);
}

class FakeElement {
  constructor(tag, attrs = {}, parent = null) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.parentElement = parent;
    this.children = [];
    this.style = {
      props: new Map(),
      display: "",
      setProperty(k, v) {
        this.props.set(k, v);
      },
      getPropertyValue(k) {
        return this.props.get(k) ?? "";
      },
    };
    this.listeners = new Map();
    this.open = false;
    this.textContent = "";
    this.className = "";
    this.offsetWidth = 180;
    this.offsetHeight = 120;
    if (parent) parent.children.push(this);
  }
  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  matches(selector) {
    for (const part of selector.split(",").map((s) => s.trim())) {
      if (part === "[data-bcpath]" && this.attrs.has("data-bcpath")) return true;
      if (part === "[data-bcagent]" && this.attrs.has("data-bcagent")) return true;
      if (part === "[data-cp-file-src]" && this.attrs.has("data-cp-file-src")) return true;
      if (part === "a[href]" && this.tagName === "A" && this.attrs.has("href")) return true;
      if (part === "a" && this.tagName === "A") return true;
      if (part === '[role="link"]' && this.attrs.get("role") === "link") return true;
      if (part === '[data-testid="assistant-message"]' && this.attrs.get("data-testid") === "assistant-message") return true;
      if (part === '[data-testid="agent-chat-scroll"]' && this.attrs.get("data-testid") === "agent-chat-scroll") return true;
    }
    return false;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  attachShadow() {
    return { append: () => {} };
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...items) {
    for (const item of items) {
      if (item instanceof FakeElement) this.appendChild(item);
    }
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  click() {
    for (const fn of this.listeners.get("click") ?? []) {
      fn({ detail: 1, preventDefault: () => {}, stopPropagation: () => {} });
    }
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  focus() {}
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    }
  }
}

function createFakeDom(pathname = "/h/srv_local/agent/agent_1") {
  const docListeners = new Map();
  const winListeners = new Map();
  const body = new FakeElement("body");
  const dialogs = [];
  const menus = [];
  const storage = new Map();
  const doc = {
    body,
    createElement(tag) {
      const el = new FakeElement(tag);
      if (tag === "dialog") dialogs.push(el);
      if (tag === "div") menus.push(el);
      return el;
    },
    getSelection() {
      return { isCollapsed: true, toString: () => "" };
    },
    addEventListener(type, fn, capture) {
      const list = docListeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      docListeners.set(type, list);
    },
    removeEventListener(type, fn, capture) {
      const list = docListeners.get(type) ?? [];
      docListeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
      );
    },
    dispatchClick(event) {
      const list = [...(winListeners.get("click") ?? []), ...(docListeners.get("click") ?? [])];
      for (const item of list) {
        if (typeof item === "function") item(event);
        else item.fn(event);
      }
    },
    clickListenerCount() {
      return (winListeners.get("click") ?? []).length + (docListeners.get("click") ?? []).length;
    },
  };
  const win = {
    location: { pathname },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); },
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener(type, fn, capture) {
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      winListeners.set(type, list);
    },
    removeEventListener(type, fn, capture) {
      const list = winListeners.get(type) ?? [];
      winListeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
      );
    },
  };
  return { doc, win, dialogs, menus, storage };
}

function loadPathLinkMenu(globals = {}) {
  delete globalThis.__beautifulChatPathModClickV2;
  return loadTs(
    "client/components/path-link-menu.ts",
    {
      "@getpaseo/plugin/client/ui": { copyText: async () => {} },
      "react-native": { Platform: { OS: "web" } },
      "../../shared/file-rpc": {
        revealPathRpc: { name: "file.reveal" },
        stripSelector: (p) => p.trim().replace(/(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)$/, ""),
      },
      "../preferences": {
        getEnhancerPreferences: () => ({ confirmOpenPath: true }),
        updateEnhancerPreferences: () => {},
      },
      "./theme-tokens": { radius: { block: 8, chip: 4 } },
      "./workspace-file-open": {
        canOpenInWorkspaceFilePanel: () => false,
        openInWorkspaceFilePanel: () => false,
        revealInWorkspaceFilesPanel: () => false,
        toWorkspaceRelativePath: () => null,
      },
    },
    globals,
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("isExecutableOpenPath allows documents/reports/code and flags executables/installers", () => {
  const { isExecutableOpenPath } = loadTs("shared/path-open-policy.ts");
  for (const doc of [
    "/workspace/demo/data/家庭收支报告.html",
    "/workspace/demo/SKILL.md",
    "/workspace/demo/data/report_2026.xlsx",
    "/workspace/demo/config/categories.json",
    "/workspace/demo/scripts/xlsx2xls.py",
    "/workspace/demo/report.pdf",
    "/workspace/demo/data",
  ]) {
    assert.equal(isExecutableOpenPath(doc), false, doc);
  }
  for (const exe of [
    "/Applications/Paseo.app",
    "/tmp/install.pkg",
    "/tmp/setup.dmg",
    "/tmp/run.sh",
    "/tmp/run.command",
    "C:\\tools\\app.exe",
    "C:\\tools\\run.ps1",
  ]) {
    assert.equal(isExecutableOpenPath(exe), true, exe);
  }
});

test("classifyModifierClick maps Cmd+Click to open, Opt+Cmd+Click to reveal, and leaves plain click null", () => {
  const { classifyModifierClick } = loadPathLinkMenu();
  assert.equal(classifyModifierClick({ button: 0, metaKey: false, altKey: false }), null);
  assert.equal(classifyModifierClick({ button: 0, metaKey: true, altKey: false }), "open");
  assert.equal(classifyModifierClick({ button: 0, metaKey: true, altKey: true }), "reveal");
  assert.equal(classifyModifierClick({ button: 2, metaKey: true, altKey: false }), null);
  assert.equal(classifyModifierClick({ button: 0, metaKey: true, ctrlKey: true }), null);
  assert.equal(classifyModifierClick({ button: 0, metaKey: true, shiftKey: true }), null);
  assert.equal(classifyModifierClick({ button: 0, metaKey: false, altKey: true }), null);
});

test("extractDocumentPathFromElement extracts file links across all renderers and ignores web/internal links", () => {
  const { extractDocumentPathFromElement } = loadPathLinkMenu({ Element: FakeElement });

  // 1. Paseo native file:// link with percent-encoded Chinese & line selector
  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const htmlLink = new FakeElement(
    "a",
    { href: "file:///workspace/demo/data/%E5%AE%B6%E5%BA%AD%E6%94%B6%E6%94%AF%E6%8A%A5%E5%91%8A.html#L10-L20" },
    reply,
  );
  assert.equal(
    extractDocumentPathFromElement(htmlLink)?.path,
    "/workspace/demo/data/家庭收支报告.html",
  );

  // 2. paseo-chat-polish file-chip (<code> inside <a>) with relative path
  const chipAnchor = new FakeElement("a", { href: "scripts/generate.py:42" }, reply);
  const chipCode = new FakeElement("code", { "data-cp-file-src": "scripts/generate.py:42" }, chipAnchor);
  assert.equal(extractDocumentPathFromElement(chipCode)?.path, "scripts/generate.py");

  // 3. beautiful-chat [data-bcpath]
  const bcNode = new FakeElement("span", { "data-bcpath": "/workspace/demo/SKILL.md#L5" }, reply);
  assert.equal(extractDocumentPathFromElement(bcNode)?.path, "/workspace/demo/SKILL.md");

  // 4. genui <File> (<a style="display: contents" href="/abs/file.md:12">)
  const genuiFile = new FakeElement("a", {
    href: "/workspace/docs/notes.md:12",
    style: "display: contents",
  });
  const genuiChild = new FakeElement("span", {}, genuiFile);
  assert.equal(extractDocumentPathFromElement(genuiChild)?.path, "/workspace/docs/notes.md");

  // 5. Bare <a> without href inside assistant-message & [role="link"] with aria-label
  const bareAnchor = new FakeElement("a", { title: "/workspace/demo/report.html" }, reply);
  assert.equal(extractDocumentPathFromElement(bareAnchor)?.path, "/workspace/demo/report.html");
  const roleLink = new FakeElement("span", { role: "link", "aria-label": "File link: /workspace/demo/README.md" }, reply);
  assert.equal(extractDocumentPathFromElement(roleLink)?.path, "/workspace/demo/README.md");

  // 6. Non-file links must return null
  for (const href of [
    "https://example.com/report.html",
    "http://127.0.0.1:6767/api/health",
    "mailto:test@example.com",
    "paseo://agent/123",
    "#heading",
    "/h/srv_123/agent/abc",
    "/settings/plugins",
    "/sessions",
  ]) {
    const a = new FakeElement("a", { href }, reply);
    assert.equal(extractDocumentPathFromElement(a), null, `should ignore ${href}`);
  }
});

test("Cmd+Click opens HTML/MD/symlink directly in default app without confirmation dialog; plain click stays untouched", async () => {
  const { doc, win, dialogs } = createFakeDom("/h/srv_remote/agent/agent_1");
  const mod = loadPathLinkMenu({ document: doc, window: win, Element: FakeElement });

  const rpcCalls = [];
  const client = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_remote" } }) },
      agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: "/workspace/demo" } }) }) },
      workspaces: { ref: () => ({ directory: "/workspace/demo", refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      rpcCalls.push(input);
      if (input.check) {
        // Simulate symlink resolution: .claude/skills/... -> shared-skills/...
        const real = input.path.includes(".claude/skills/")
          ? "/shared/skills/demo/SKILL.md"
          : input.path;
        return {
          revealed: null,
          launch: null,
          policy: { path: real, risky: true, outsideWorkingFolder: true },
          error: null,
        };
      }
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const cleanup = mod.installPathLinkMenu(client);
  await flush();

  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const link = new FakeElement(
    "a",
    { href: "file:///workspace/demo/.claude/skills/demo/SKILL.md" },
    reply,
  );

  // Plain left-click: completely untouched!
  let prevented = false;
  let stopped = false;
  doc.dispatchClick({
    button: 0,
    metaKey: false,
    altKey: false,
    target: link,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
    stopImmediatePropagation: () => {},
  });
  await flush();
  assert.equal(prevented, false);
  assert.equal(stopped, false);
  assert.equal(rpcCalls.length, 0);

  // Command + Left-click on symlinked MD file: intercepts, resolves realpath, opens directly!
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    target: link,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
    stopImmediatePropagation: () => {},
  });
  await flush();
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(dialogs.some((d) => d.open), false);
  assert.equal(rpcCalls.length, 2);
  assert.equal(rpcCalls[0].check, true);
  assert.equal(rpcCalls[1].open, true);
  assert.equal(rpcCalls[1].confirmed, true);
  assert.equal(rpcCalls[1].path, "/shared/skills/demo/SKILL.md");

  // Command + Left-click on .sh script: opens safety confirmation dialog instead of running directly!
  rpcCalls.length = 0;
  const shLink = new FakeElement("a", { href: "/workspace/demo/deploy.sh" }, reply);
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    target: shLink,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].check, true);
  assert.equal(dialogs.some((d) => d.open), true);

  cleanup();
  assert.equal(doc.clickListenerCount(), 0);
});

test("Option+Command+Click opens containing directory (reveal) and resolves relative paths via workspace/agent cwd", async () => {
  const { doc, win } = createFakeDom("/h/srv_remote/workspace/ws_1");
  const mod = loadPathLinkMenu({ document: doc, window: win, Element: FakeElement });

  const rpcCalls = [];
  const client = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_remote" } }) },
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: {
        ref: (id) => ({
          directory: id === "ws_1" ? "/workspace/demo" : null,
          refresh: async () => ({ workspaceDirectory: "/workspace/demo" }),
        }),
      },
    },
    rpc: async (_contract, input) => {
      rpcCalls.push(input);
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const cleanup = mod.installPathLinkMenu(client);
  await flush();

  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const relLink = new FakeElement("a", { href: "scripts/xlsx2xls.py" }, reply);
  const code = new FakeElement("code", { "data-cp-file-src": "scripts/xlsx2xls.py" }, relLink);

  let prevented = false;
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: true,
    target: code,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(prevented, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].open, false);
  assert.equal(rpcCalls[0].path, "/workspace/demo/scripts/xlsx2xls.py");

  cleanup();
});

test("Multi-host registers a single capture listener and opens synced files on local host first", async () => {
  const { doc, win } = createFakeDom("/h/srv_remote/agent/agent_remote");
  const mod = loadPathLinkMenu({ document: doc, window: win, Element: FakeElement });

  const remoteCalls = [];
  const localCalls = [];

  const remoteClient = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_remote" } }) },
      agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: "/workspace/demo" } }) }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      remoteCalls.push(input);
      if (input.check) {
        return { revealed: null, launch: null, policy: { path: input.path, risky: false, outsideWorkingFolder: false }, error: null };
      }
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const localClient = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_local" } }) },
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      localCalls.push(input);
      if (input.check) {
        if (input.path.startsWith("/workspace/")) {
          return { revealed: null, launch: null, policy: { path: input.path, risky: true, outsideWorkingFolder: null }, error: null };
        }
        return { revealed: null, launch: null, policy: null, error: "ENOENT" };
      }
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const c1 = mod.installPathLinkMenu(remoteClient);
  const c2 = mod.installPathLinkMenu(localClient);
  assert.equal(doc.clickListenerCount(), 1, "must install only one capture listener across all hosts");
  // Even before local host renders a chat (isLocal === null), marking remote owner as isLocal=false
  // causes the sole unmounted sibling host to be probed first for synced files!
  mod.markLocalPathHost(remoteClient.paseo, false);
  await flush();

  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const syncedHtml = new FakeElement(
    "a",
    { href: "file:///workspace/demo/data/%E5%AE%B6%E5%BA%AD%E6%94%B6%E6%94%AF%E6%8A%A5%E5%91%8A.html" },
    reply,
  );

  // Synced file -> probed and opened on local host (srv_local), zero RPC to remote host!
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    target: syncedHtml,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(remoteCalls.length, 0);
  assert.equal(localCalls.length, 2);
  assert.equal(localCalls[0].check, true);
  assert.equal(localCalls[1].open, true);
  assert.equal(localCalls[1].confirmed, true);
  assert.equal(localCalls[1].path, "/workspace/demo/data/家庭收支报告.html");

  // Remote-only file (/tmp/only-on-remote.md) -> local probe fails -> falls back to remote owner!
  localCalls.length = 0;
  remoteCalls.length = 0;
  const remoteOnly = new FakeElement("a", { href: "/tmp/only-on-remote.md" }, reply);
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: true,
    target: remoteOnly,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(localCalls.length, 1); // probe only
  assert.equal(remoteCalls.length, 1);
  assert.equal(remoteCalls[0].open, false);
  assert.equal(remoteCalls[0].path, "/tmp/only-on-remote.md");

  c1();
  assert.equal(doc.clickListenerCount(), 1, "still active while second host mounted");
  c2();
  assert.equal(doc.clickListenerCount(), 0, "removed when last host unmounts");
});

test("markHostConnectionType identifies directSocket local host even before hosts.list resolves", async () => {
  const { doc, win } = createFakeDom("/h/srv_remote/agent/agent_remote");
  const mod = loadPathLinkMenu({ document: doc, window: win, Element: FakeElement });

  let resolveLocalHosts;
  const remoteCalls = [];
  const localCalls = [];

  const remoteClient = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_remote" } }) },
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      remoteCalls.push(input);
      return { revealed: input.path, launch: "completed", policy: { path: input.path, risky: false, outsideWorkingFolder: false }, error: null };
    },
  };

  const localClient = {
    paseo: {
      hosts: { list: () => new Promise((r) => { resolveLocalHosts = () => r({ self: { serverId: "srv_local" } }); }) },
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      localCalls.push(input);
      if (input.check) {
        return { revealed: null, launch: null, policy: { path: input.path, risky: false, outsideWorkingFolder: null }, error: null };
      }
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const c1 = mod.installPathLinkMenu(remoteClient);
  const c2 = mod.installPathLinkMenu(localClient);

  // Connection types reported BEFORE localClient.hosts.list() resolves!
  mod.markHostConnectionType("srv_local", "directSocket");
  mod.markHostConnectionType("srv_remote", "relay");
  resolveLocalHosts();
  await flush();

  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const link = new FakeElement("a", { href: "file:///workspace/demo/report.html" }, reply);
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    target: link,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(remoteCalls.length, 0);
  assert.equal(localCalls.length, 2);
  assert.equal(localCalls[1].open, true);
  assert.equal(localCalls[1].path, "/workspace/demo/report.html");

  c1();
  c2();
});

test("Multi-host unknown locality prompts once with host labels, persists to localStorage, and opens silently thereafter", async () => {
  const { doc, win, menus, storage } = createFakeDom("/h/srv_remote/agent/agent_remote");
  const mod = loadPathLinkMenu({ document: doc, window: win, Element: FakeElement });

  const remoteCalls = [];
  const localCalls = [];

  const remoteClient = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_remote", label: "Remote Box" } }) },
      agents: { ref: () => ({ refresh: async () => ({ agent: { cwd: "/workspace/demo" } }) }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      remoteCalls.push(input);
      return { revealed: input.path, launch: "completed", policy: { path: input.path, risky: false, outsideWorkingFolder: false }, error: null };
    },
  };

  const localClient = {
    paseo: {
      hosts: { list: async () => ({ self: { serverId: "srv_local" } }) },
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: { ref: () => ({ directory: null, refresh: async () => null }) },
    },
    rpc: async (_contract, input) => {
      localCalls.push(input);
      if (input.check) {
        if (input.path.startsWith("/workspace/")) {
          return { revealed: null, launch: null, policy: { path: input.path, risky: false, outsideWorkingFolder: null }, error: null };
        }
        return { revealed: null, launch: null, policy: null, error: "ENOENT" };
      }
      return { revealed: input.path, launch: "completed", policy: null, error: null };
    },
  };

  const c1 = mod.installPathLinkMenu(remoteClient);
  const c2 = mod.installPathLinkMenu(localClient);
  // Label supplied via useHosts() summary (like Paseo 0.22 without activeConnection)
  mod.recordHostSummary("srv_local", "Laptop");
  mod.recordHostSummary("srv_remote", "Remote Box");
  await flush();

  const reply = new FakeElement("div", { "data-testid": "assistant-message" });
  const link = new FakeElement("a", { href: "file:///workspace/demo/report.html" }, reply);

  // 1st Cmd+Click: locality unknown -> opens 1-time chooser, no RPC fired yet
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    clientX: 200,
    clientY: 200,
    target: link,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(remoteCalls.length, 0);
  assert.equal(localCalls.length, 0);

  const chooserMenu = menus.find((m) => m.attrs.get("role") === "menu" && m.children.some((c) => c.attrs.get("data-bc-host-choice")));
  assert.ok(chooserMenu, "chooser menu should be rendered");
  const choiceButtons = chooserMenu.children.filter((c) => c.attrs.has("data-bc-host-choice"));
  assert.equal(choiceButtons.length, 2);
  const laptopBtn = choiceButtons.find((b) => b.attrs.get("data-bc-host-choice") === "srv_local");
  const remoteBtn = choiceButtons.find((b) => b.attrs.get("data-bc-host-choice") === "srv_remote");
  assert.equal(laptopBtn?.textContent, "Laptop");
  assert.equal(remoteBtn?.textContent, "Remote Box (当前会话)");

  // User picks Laptop once -> saved in localStorage AND immediately opens on srv_local!
  laptopBtn.click();
  await flush();

  assert.equal(storage.get(mod.PREFERRED_OPEN_HOST_STORAGE_KEY), "srv_local");
  assert.equal(remoteCalls.length, 0);
  assert.equal(localCalls.length, 2);
  assert.equal(localCalls[1].open, true);
  assert.equal(localCalls[1].path, "/workspace/demo/report.html");

  // 2nd click (Opt+Cmd+Click): zero chooser, directly reveals on srv_local!
  localCalls.length = 0;
  remoteCalls.length = 0;
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: true,
    clientX: 200,
    clientY: 200,
    target: link,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(remoteCalls.length, 0);
  assert.equal(localCalls.length, 2);
  assert.equal(localCalls[0].check, true);
  assert.equal(localCalls[1].open, false);
  assert.equal(localCalls[1].path, "/workspace/demo/report.html");

  // 3rd click on remote-only file: probes srv_local (ENOENT) -> falls back to srv_remote!
  localCalls.length = 0;
  remoteCalls.length = 0;
  const remoteOnly = new FakeElement("a", { href: "/tmp/remote-only.log" }, reply);
  doc.dispatchClick({
    button: 0,
    metaKey: true,
    altKey: false,
    clientX: 200,
    clientY: 200,
    target: remoteOnly,
    preventDefault: () => {},
    stopPropagation: () => {},
    stopImmediatePropagation: () => {},
  });
  await flush();

  assert.equal(localCalls.length, 1);
  assert.equal(remoteCalls.length, 2);
  assert.equal(remoteCalls[1].open, true);
  assert.equal(remoteCalls[1].path, "/tmp/remote-only.log");

  c1();
  c2();
});
