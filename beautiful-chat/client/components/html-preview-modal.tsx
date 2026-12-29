import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRpc, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import { htmlPreviewRpc, isHtmlPreviewPath } from "../../shared/html-preview-rpc";

export const HTML_PREVIEW_BRIDGE_GLOBAL = "__beautifulChatHtmlPreviewV1";

export interface HtmlPreviewRequest {
  path: string;
  cwd?: string;
}

export interface HtmlPreviewBridgeRegistry {
  apiVersion: 1;
  hosts: Map<string, (request: HtmlPreviewRequest) => void>;
  fallback: ((request: HtmlPreviewRequest) => void) | null;
}

interface HostHtmlFrameHandle {
  postMessage(message: unknown): void;
}

interface HostHtmlFrameProps {
  ref?: React.Ref<HostHtmlFrameHandle>;
  html: string;
  fill?: boolean;
  scrollEnabled?: boolean;
  testID?: string;
  onMessage?: (value: unknown) => void;
  onLoad?: () => void;
}

type HostHtmlFrameComponent = React.ComponentType<HostHtmlFrameProps>;

function hostHtmlFrame(): HostHtmlFrameComponent | null {
  if (!("HtmlFrame" in pluginUi)) return null;
  const candidate = (pluginUi as Record<string, unknown>).HtmlFrame;
  if (typeof candidate === "function") return candidate as HostHtmlFrameComponent;
  if (typeof candidate === "object" && candidate !== null && "$$typeof" in candidate) {
    return candidate as HostHtmlFrameComponent;
  }
  return null;
}

function getBridgeRegistry(): HtmlPreviewBridgeRegistry {
  const g = globalThis as unknown as Record<string, HtmlPreviewBridgeRegistry | undefined>;
  let reg = g[HTML_PREVIEW_BRIDGE_GLOBAL];
  if (!reg || reg.apiVersion !== 1) {
    reg = { apiVersion: 1, hosts: new Map(), fallback: null };
    g[HTML_PREVIEW_BRIDGE_GLOBAL] = reg;
  }
  return reg;
}

/**
 * Opens an `.html`/`.htm` file in the full-screen E2EE preview modal for the
 * given Paseo host (`serverId`). Returns false if no modal host is mounted or
 * the path is not an HTML file.
 */
export function openCrossPluginHtmlPreview(
  serverId: string | null | undefined,
  path: string,
  cwd?: string,
): boolean {
  if (!isHtmlPreviewPath(path)) return false;
  const reg = getBridgeRegistry();
  const handler = (serverId ? reg.hosts.get(serverId) : undefined) ?? reg.fallback;
  if (!handler) return false;
  handler({ path, cwd });
  return true;
}

// Track active mounted instances per host so opening never spawns duplicate Modals
// when several chat tabs share one host.
const activeOpenersByHost = new Map<string, Array<(request: HtmlPreviewRequest) => void>>();

function registerHostOpener(
  hostId: string,
  opener: (request: HtmlPreviewRequest) => void,
): () => void {
  const list = activeOpenersByHost.get(hostId) ?? [];
  list.push(opener);
  activeOpenersByHost.set(hostId, list);

  const dispatch = (req: HtmlPreviewRequest) => {
    const current = activeOpenersByHost.get(hostId);
    const target = current && current.length > 0 ? current[current.length - 1] : undefined;
    target?.(req);
  };

  const reg = getBridgeRegistry();
  reg.hosts.set(hostId, dispatch);
  reg.fallback = dispatch;

  return () => {
    const current = activeOpenersByHost.get(hostId);
    if (current) {
      const idx = current.lastIndexOf(opener);
      if (idx >= 0) current.splice(idx, 1);
      if (current.length === 0) {
        activeOpenersByHost.delete(hostId);
        if (reg.hosts.get(hostId) === dispatch) reg.hosts.delete(hostId);
        if (reg.fallback === dispatch) {
          const nextDispatch = reg.hosts.values().next().value ?? null;
          reg.fallback = nextDispatch;
        }
      }
    }
  };
}

/**
 * Script appended to full-screen preview HTML to support:
 * - Auto-fit width for wide slides (e.g. 1600x900) on foldable / mobile screens
 * - Toolbar step zoom (`35%`..`300%`) and reset (`100%`)
 * - Two-finger pinch-to-zoom without reloading the WebView
 */
export const HTML_PREVIEW_ZOOM_SCRIPT = `<script>
(function () {
  if (window.__bcHtmlPreviewZoomInstalled) return;
  window.__bcHtmlPreviewZoomInstalled = true;
  var MIN = 35, MAX = 300, scale = 100;
  var style = document.createElement("style");
  (document.head || document.documentElement).appendChild(style);

  function postScale() {
    try { window.parent.postMessage({ type: "bc-html-scale", scale: scale }, "*"); } catch (e) {}
  }
  function applyScale(next) {
    scale = Math.max(MIN, Math.min(MAX, Math.round(next)));
    if (scale === 100) {
      style.textContent = "";
    } else {
      style.textContent =
        "html{transform-origin:0 0!important;transform:scale(" + (scale / 100) + ")!important;overflow:auto!important;}";
    }
    postScale();
  }
  function fitToWidth() {
    style.textContent = "";
    scale = 100;
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var body = document.body;
    var sw = Math.max(
      document.documentElement ? document.documentElement.scrollWidth : 0,
      body ? body.scrollWidth : 0
    );
    if (vw > 0 && sw > vw + 16) {
      applyScale(Math.floor((vw / sw) * 100));
    } else {
      postScale();
    }
  }

  window.addEventListener("message", function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.type !== "bc-html-zoom") return;
    if (msg.action === "fit") fitToWidth();
    else if (msg.action === "reset") applyScale(100);
    else if (msg.action === "step" && typeof msg.delta === "number") applyScale(scale + msg.delta);
  });

  var pinchStart = null;
  function dist(a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }
  window.addEventListener("touchstart", function (ev) {
    if (ev.touches && ev.touches.length === 2) {
      ev.preventDefault();
      pinchStart = { scale: scale, dist: dist(ev.touches[0], ev.touches[1]) };
    }
  }, { passive: false });
  window.addEventListener("touchmove", function (ev) {
    if (pinchStart && pinchStart.dist > 0 && ev.touches && ev.touches.length === 2) {
      ev.preventDefault();
      var next = pinchStart.scale * (dist(ev.touches[0], ev.touches[1]) / pinchStart.dist);
      applyScale(next);
    }
  }, { passive: false });
  function endPinch() { pinchStart = null; }
  window.addEventListener("touchend", endPinch);
  window.addEventListener("touchcancel", endPinch);

  if (document.readyState === "complete") setTimeout(fitToWidth, 60);
  else window.addEventListener("load", function () { setTimeout(fitToWidth, 60); });
})();
</script>`;

export function injectPreviewZoomScript(rawHtml: string): string {
  if (/<\/body>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/body>/i, `${HTML_PREVIEW_ZOOM_SCRIPT}</body>`);
  }
  return `${rawHtml}${HTML_PREVIEW_ZOOM_SCRIPT}`;
}

interface PreviewState {
  status: "loading" | "ready" | "error";
  requestPath: string;
  name: string;
  resolvedPath: string | null;
  html: string | null;
  error: string | null;
}

function basenameOf(path: string): string {
  const clean = path.split(/[?#]/, 1)[0] ?? path;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Invisible composer item (returns null when closed) that hosts the full-screen
 * E2EE HTML preview Modal for its Paseo daemon host.
 */
export function HtmlPreviewHost({ theme, host }: PluginComposerItemProps) {
  const fetchHtml = useRpc(htmlPreviewRpc);
  const frameRef = useRef<HostHtmlFrameHandle>(null);
  const reqSeqRef = useRef(0);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [scale, setScale] = useState(100);

  const openPreview = useCallback(
    (req: HtmlPreviewRequest) => {
      const seq = ++reqSeqRef.current;
      setShowSource(false);
      setScale(100);
      setPreview({
        status: "loading",
        requestPath: req.path,
        name: basenameOf(req.path),
        resolvedPath: null,
        html: null,
        error: null,
      });
      void fetchHtml({ cwd: req.cwd ?? "", path: req.path })
        .then((res) => {
          if (reqSeqRef.current !== seq) return;
          if (res.error || res.html === null) {
            setPreview({
              status: "error",
              requestPath: req.path,
              name: res.name ?? basenameOf(req.path),
              resolvedPath: res.path,
              html: null,
              error: res.error ?? "无法读取 HTML 文件",
            });
            return;
          }
          setPreview({
            status: "ready",
            requestPath: req.path,
            name: res.name ?? basenameOf(req.path),
            resolvedPath: res.path,
            html: res.html,
            error: null,
          });
        })
        .catch((err: unknown) => {
          if (reqSeqRef.current !== seq) return;
          setPreview({
            status: "error",
            requestPath: req.path,
            name: basenameOf(req.path),
            resolvedPath: null,
            html: null,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    },
    [fetchHtml],
  );

  useEffect(() => registerHostOpener(host.id, openPreview), [host.id, openPreview]);

  const close = useCallback(() => {
    reqSeqRef.current += 1;
    setPreview(null);
  }, []);

  const sendZoom = useCallback((action: "fit" | "reset" | "step", delta?: number) => {
    frameRef.current?.postMessage({ type: "bc-html-zoom", action, ...(delta !== undefined ? { delta } : {}) });
  }, []);

  const onFrameMessage = useCallback((value: unknown) => {
    if (
      value &&
      typeof value === "object" &&
      "type" in value &&
      (value as { type?: unknown }).type === "bc-html-scale" &&
      "scale" in value &&
      typeof (value as { scale?: unknown }).scale === "number"
    ) {
      setScale((value as { scale: number }).scale);
    }
  }, []);

  const Frame = hostHtmlFrame();
  const renderedHtml = useMemo(
    () => (preview?.html ? injectPreviewZoomScript(preview.html) : ""),
    [preview?.html],
  );

  if (!preview) return null;

  const bg = theme.colors.surface0 ?? "#141414";
  const barBg = theme.colors.surface1 ?? "#1e1e1e";
  const btnBg = theme.colors.surface2 ?? "#2a2a2a";
  const fg = theme.colors.foreground ?? "#f0f0f0";
  const muted = theme.colors.foregroundMuted ?? "#a0a0a0";
  const border = theme.colors.border ?? "rgba(128,128,128,0.25)";
  const topPad = Platform.OS === "ios" ? 48 : 8;

  const btnStyle = {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: btnBg,
  };
  const btnText = { color: fg, fontSize: 12, fontWeight: "500" as const };

  return (
    <Modal visible animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: bg, paddingTop: topPad }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 10,
            paddingVertical: 8,
            backgroundColor: barBg,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: border,
          }}
        >
          <Text
            numberOfLines={1}
            style={{ flex: 1, minWidth: 0, color: fg, fontSize: 13.5, fontWeight: "600" }}
          >
            {preview.name}
          </Text>
          {preview.status === "ready" && !showSource && Frame ? (
            <>
              <Pressable accessibilityRole="button" onPress={() => sendZoom("fit")} style={btnStyle}>
                <Text style={btnText}>适应</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => sendZoom("step", -15)} style={btnStyle}>
                <Text style={btnText}>−</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => sendZoom("reset")} style={btnStyle}>
                <Text style={btnText}>{scale}%</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => sendZoom("step", 15)} style={btnStyle}>
                <Text style={btnText}>+</Text>
              </Pressable>
            </>
          ) : null}
          {preview.status === "ready" ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowSource((prev) => !prev)}
              style={btnStyle}
            >
              <Text style={btnText}>{showSource ? "预览" : "源码"}</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={close} style={btnStyle}>
            <Text style={btnText}>关闭</Text>
          </Pressable>
        </View>

        <View style={{ flex: 1, minHeight: 0 }}>
          {preview.status === "loading" ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
              <Text style={{ color: muted, fontSize: 13 }}>正在通过加密通道加载 HTML 报告…</Text>
            </View>
          ) : preview.status === "error" ? (
            <View style={{ padding: 20, gap: 8 }}>
              <Text style={{ color: fg, fontSize: 14, fontWeight: "600" }}>无法预览该 HTML 文件</Text>
              <Text selectable style={{ color: muted, fontSize: 12.5 }}>{preview.error}</Text>
              <Text selectable style={{ color: muted, fontSize: 11.5 }}>{preview.requestPath}</Text>
            </View>
          ) : showSource || !Frame ? (
            <ScrollView style={{ flex: 1 }}>
              <Text
                selectable
                style={{
                  color: fg,
                  padding: 12,
                  fontSize: 12,
                  fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
                }}
              >
                {preview.html ?? ""}
              </Text>
            </ScrollView>
          ) : (
            <Frame
              ref={frameRef}
              html={renderedHtml}
              fill
              scrollEnabled
              testID="bc-html-fullscreen-frame"
              onMessage={onFrameMessage}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}
