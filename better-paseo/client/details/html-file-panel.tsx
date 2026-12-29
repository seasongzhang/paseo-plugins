import React, { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { selectionColorProps } from "../components/text-selection";
import * as pluginClient from "@getpaseo/plugin/client";
import { hostLanguage, useHostLanguageVersion } from "../i18n/host-language";
import { hostHtmlFrame, type HostHtmlFrameComponent, type HostHtmlFrameHandle } from "./host-frames";

const MAX_HTML_BYTES = 20 * 1024 * 1024;

const FULLSCREEN_ZOOM_SCRIPT = `<script>
(function () {
  if (window.__bpHtmlFsZoomInstalled) return;
  window.__bpHtmlFsZoomInstalled = true;
  var MIN = 35, MAX = 300, scale = 100;
  var style = document.createElement("style");
  (document.head || document.documentElement).appendChild(style);
  function postScale() {
    try { window.parent.postMessage({ type: "bp-html-fs-scale", scale: scale }, "*"); } catch (e) {}
  }
  function applyScale(next) {
    scale = Math.max(MIN, Math.min(MAX, Math.round(next)));
    style.textContent = scale === 100 ? "" :
      "html{transform-origin:0 0!important;transform:scale(" + (scale / 100) + ")!important;overflow:auto!important;}";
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
    if (vw > 0 && sw > vw + 16) applyScale(Math.floor((vw / sw) * 100));
    else postScale();
  }
  window.addEventListener("message", function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.type !== "bp-html-fs-zoom") return;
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
      applyScale(pinchStart.scale * (dist(ev.touches[0], ev.touches[1]) / pinchStart.dist));
    }
  }, { passive: false });
  function endPinch() { pinchStart = null; }
  window.addEventListener("touchend", endPinch);
  window.addEventListener("touchcancel", endPinch);
  if (document.readyState === "complete") setTimeout(fitToWidth, 60);
  else window.addEventListener("load", function () { setTimeout(fitToWidth, 60); });
})();
</script>`;

function withFullscreenZoomScript(rawHtml: string): string {
  if (/<\/body>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/body>/i, `${FULLSCREEN_ZOOM_SCRIPT}</body>`);
  }
  return `${rawHtml}${FULLSCREEN_ZOOM_SCRIPT}`;
}

type FileHandle = { size: number; watch(listener: () => void): () => void };
type PanelProps = {
  file: FileHandle;
  params?: { path?: string };
  theme: {
    colors: {
      foreground: string;
      foregroundMuted: string;
      border: string;
      surface0?: string;
      surface1?: string;
      surface2?: string;
    };
  };
};
type UseFileText = (file: FileHandle) =>
  | { status: "loading" }
  | { status: "ready"; text: string }
  | { status: "error"; error: Error };

export function registerHtmlFilePanel(client: unknown) {
  if (!client || typeof client !== "object" ||
      !("addFilePanel" in client) || typeof client.addFilePanel !== "function") return;
  const Frame = hostHtmlFrame();
  if (!Frame || !("useFileText" in pluginClient) || typeof pluginClient.useFileText !== "function") return;
  const useFileText = pluginClient.useFileText as UseFileText;
  const unregister: () => void = client.addFilePanel({
    id: "html-preview",
    title: "HTML",
    icon: "FileText",
    files: { extensions: ["html", "htm"] },
    Component(props: PanelProps) {
      useHostLanguageVersion();
      const zh = hostLanguage() === "zh";
      const { file, theme } = props;
      const subscribe = useCallback((notify: () => void) => file.watch(notify), [file]);
      const tooLarge = useSyncExternalStore(subscribe, () => file.size > MAX_HTML_BYTES);
      if (tooLarge) {
        return <Text style={{ padding: 16, color: theme.colors.foregroundMuted }}>
          {zh ? "HTML 预览仅支持 20 MiB 以内的文件" : "HTML preview supports files up to 20 MiB."}
        </Text>;
      }
      return <HtmlContent {...props} Frame={Frame} useFileText={useFileText} zh={zh} />;
    },
  });
  return unregister;
}

function HtmlContent({ file, params, theme, Frame, useFileText, zh }: PanelProps & {
  Frame: HostHtmlFrameComponent;
  useFileText: UseFileText;
  zh: boolean;
}) {
  const state = useFileText(file);
  const [source, setSource] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [scale, setScale] = useState(100);
  const fsFrameRef = useRef<HostHtmlFrameHandle>(null);
  const { foreground, foregroundMuted, border, surface0, surface1, surface2 } = theme.colors;

  const fullscreenHtml = useMemo(
    () => (fullscreen && state.status === "ready" ? withFullscreenZoomScript(state.text) : ""),
    [fullscreen, state],
  );

  const sendZoom = useCallback((action: "fit" | "reset" | "step", delta?: number) => {
    fsFrameRef.current?.postMessage({ type: "bp-html-fs-zoom", action, ...(delta !== undefined ? { delta } : {}) });
  }, []);

  const onFsMessage = useCallback((value: unknown) => {
    if (
      value &&
      typeof value === "object" &&
      "type" in value &&
      (value as { type?: unknown }).type === "bp-html-fs-scale" &&
      "scale" in value &&
      typeof (value as { scale?: unknown }).scale === "number"
    ) {
      setScale((value as { scale: number }).scale);
    }
  }, []);

  if (state.status !== "ready") {
    return <Text style={{ padding: 16, color: foregroundMuted }}>
      {state.status === "error" ? state.error.message : zh ? "正在加载…" : "Loading…"}
    </Text>;
  }

  const fileName = params?.path?.split(/[\\/]/).filter(Boolean).pop() ?? "HTML";
  const btnStyle = {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: surface2 ?? "rgba(128,128,128,0.16)",
  };
  const btnText = { color: foreground, fontSize: 12, fontWeight: "500" as const };

  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ flexDirection: "row", justifyContent: "flex-end", borderBottomWidth: 1, borderColor: border }}>
      {(zh ? ["预览", "源代码"] : ["Preview", "Source"]).map((label, index) => {
        const selected = source === (index === 1);
        return <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
          onPress={() => setSource(index === 1)} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
          <Text style={{ color: selected ? foreground : foregroundMuted, fontWeight: selected ? "600" : "400" }}>{label}</Text>
        </Pressable>;
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={zh ? "全屏预览" : "Full screen"}
        onPress={() => {
          setScale(100);
          setFullscreen(true);
        }}
        style={{ paddingHorizontal: 12, paddingVertical: 8 }}
      >
        <Text style={{ color: foregroundMuted, fontWeight: "500" }}>{zh ? "全屏" : "Full screen"}</Text>
      </Pressable>
    </View>
    {source
      ? <ScrollView style={{ flex: 1 }}><Text selectable {...selectionColorProps()} style={{ color: foreground, padding: 12, fontFamily: "monospace" }}>{state.text}</Text></ScrollView>
      : <Frame html={state.text} fill scrollEnabled testID="html-file-frame" />}
    {fullscreen ? (
      <Modal visible animationType="fade" onRequestClose={() => setFullscreen(false)}>
        <View style={{ flex: 1, backgroundColor: surface0 ?? "#141414", paddingTop: Platform.OS === "ios" ? 48 : 8 }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 8,
              backgroundColor: surface1 ?? "#1e1e1e",
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderColor: border,
            }}
          >
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: foreground, fontSize: 13.5, fontWeight: "600" }}>
              {fileName}
            </Text>
            {!source ? (
              <>
                <Pressable accessibilityRole="button" onPress={() => sendZoom("fit")} style={btnStyle}>
                  <Text style={btnText}>{zh ? "适应" : "Fit"}</Text>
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
            <Pressable accessibilityRole="button" onPress={() => setSource((prev) => !prev)} style={btnStyle}>
              <Text style={btnText}>{source ? (zh ? "预览" : "Preview") : (zh ? "源码" : "Source")}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => setFullscreen(false)} style={btnStyle}>
              <Text style={btnText}>{zh ? "关闭" : "Close"}</Text>
            </Pressable>
          </View>
          <View style={{ flex: 1, minHeight: 0 }}>
            {source ? (
              <ScrollView style={{ flex: 1 }}>
                <Text selectable {...selectionColorProps()} style={{ color: foreground, padding: 12, fontFamily: "monospace" }}>
                  {state.text}
                </Text>
              </ScrollView>
            ) : (
              <Frame
                ref={fsFrameRef}
                html={fullscreenHtml}
                fill
                scrollEnabled
                testID="html-file-fullscreen-frame"
                onMessage={onFsMessage}
              />
            )}
          </View>
        </View>
      </Modal>
    ) : null}
  </View>;
}
