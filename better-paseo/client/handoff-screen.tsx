import React, { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { getPaseoClient, useHosts, usePaseo, type PluginClientContext, type PluginScreenProps } from "@getpaseo/plugin/client";
import { selectionColorProps } from "./components/text-selection";
import { copyText } from "@getpaseo/plugin/client/ui";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import {
  canHandOff, canReceive, checkFailed, deliver, mappedDirectory, providers, readBrief,
  sameDirectory, sessions, validDirectory, type Destination,
} from "./handoff";

const title = "跨机交接";
const screenId = "work-handoff";
export function contributeHandoff(client: PluginClientContext) {
  const removeScreen = client.addScreen({ id: screenId, title, Component: HandoffScreen });
  const removeCommand = client.addCommandCenterItem({
    id: "open-handoff", title, context: "global", icon: "ArrowRightLeft",
    keywords: ["handoff", "交接", "接力", "额度", "继续"],
    onSelect: ({ openScreen }) => openScreen({ screenId }),
  });
  const removeSlash = client.addSlashCommand({
    name: "bp-handoff", context: "agent", description: "把当前工作交给另一台电脑", argumentHint: "",
    onSubmit: ({ openScreen, agent }) => openScreen({ screenId, params: { source: agent.id } }),
  });
  return () => { removeSlash(); removeCommand(); removeScreen(); };
}

type Colors = PluginScreenProps["theme"]["colors"];
type Host = { serverId: string; label: string; status: string };
type Context = { c: Colors; hosts: readonly Host[]; api(id: string): PaseoApi; navigation: PluginScreenProps["navigation"] };
const row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 } as const;
const stack = { gap: 12 } as const;
function field(c: Colors) {
  return { borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0, color: c.foreground,
    fontSize: 14, padding: 12, borderRadius: 10, minHeight: 44 };
}

function Action({ c, label, press, active, disabled }: {
  c: Colors; label: string; press(): void; active?: boolean; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={press}
    style={({ pressed }) => ({ borderRadius: 10, paddingHorizontal: 13, minHeight: 42, maxWidth: "100%",
      justifyContent: "center", paddingVertical: 9, backgroundColor: active ? c.accent : c.surface1,
      borderWidth: 1, borderColor: active ? c.accent : c.border, opacity: disabled ? 0.46 : pressed ? 0.72 : 1 })}>
    <Text style={{ fontWeight: "600", fontSize: 14, color: active ? c.accentForeground : c.foreground }}>{label}</Text>
  </Pressable>;
}

function Hosts({ ctx, selected, choose, exclude }: {
  ctx: Context; selected: string; choose(id: string): void; exclude?: string;
}) {
  const peers = ctx.hosts.filter(h => h.serverId !== exclude);
  return <View style={row}>
    {peers.map(h => <Action key={h.serverId} c={ctx.c} label={h.label + (h.status === "online" ? "" : " · 未连接")}
      press={() => choose(h.serverId)} active={selected === h.serverId} disabled={h.status !== "online"} />)}
    {!peers.some(h => h.status === "online") && <Text style={{ color: ctx.c.foregroundMuted }}>
      请在当前 Paseo 客户端连接另一台主机，或复制交接稿到目标会话。
    </Text>}
  </View>;
}

// Each reader lives under a key for its host/agent. Late responses cannot replace another draft.
function useRead<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(load).then(value => { if (live) setData(value); }, () => { if (live) setError(true); });
    return () => { live = false; };
  }, []);
  return { data, error };
}

function agentLabel(a: PaseoAgent) {
  return (a.title || "未命名").slice(0, 62) + " · " + (a.model || a.provider) + " · " + a.id.slice(0, 6);
}

export function HandoffScreen({ theme, params, host, navigation }: PluginScreenProps) {
  const local = usePaseo();
  const connected = useHosts();
  const hosts = connected.some(h => h.serverId === host.id) ? connected :
    [{ serverId: host.id, label: host.label, status: "online" }, ...connected];
  const c = theme.colors;
  const [source, setSource] = useState(host.id);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const ctx: Context = { c, hosts, navigation, api(id) {
    if (!hosts.some(h => h.serverId === id && h.status === "online")) throw checkFailed("主机未连接");
    return id === host.id ? local : getPaseoClient(id);
  } };
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ padding: 18, paddingBottom: 64 }}>
    <View style={{ width: "100%", maxWidth: 780, alignSelf: "center", gap: 16 }}>
      <Text style={{ fontSize: 23, fontWeight: "700", color: c.foreground }}>跨机交接</Text>
      <Text style={{ color: c.foregroundMuted, lineHeight: 21 }}>
        无需原模型再回复。只传你确认的文字，文件需另行同步。交接后请让原会话保持停止。
      </Text>
      <View pointerEvents={busy ? "none" : "auto"} style={stack}>
        <View style={row}>
          <Text style={{ color: c.foreground, fontWeight: "700", flex: 1 }}>01　从哪里接手</Text>
          <Action c={c} label="重置并刷新" disabled={busy} press={() => setRefresh(n => n + 1)} />
        </View>
        <Hosts ctx={ctx} selected={source} choose={id => { if (!busy) setSource(id); }} />
      </View>
      <SourcePicker key={JSON.stringify([source, params.source, refresh])} ctx={ctx} source={source}
        initial={source === host.id ? params.source : undefined} busy={busy} setBusy={setBusy} />
    </View>
  </ScrollView>;
}

type SourceProps = { ctx: Context; source: string; busy: boolean; setBusy(value: boolean): void };
function SourcePicker({ initial, ...props }: SourceProps & { initial?: string }) {
  const { ctx, source, busy } = props;
  const { c } = ctx;
  const { data, error } = useRead(() => sessions(ctx.api(source)));
  const [id, select] = useState(initial);
  const [query, search] = useState("");
  const [count, more] = useState(8);
  if (!data) return <Text style={{ color: c.foregroundMuted }}>{error ? "无法列出会话，请检查连接后刷新。" : "正在读取会话…"}</Text>;
  const agent = data.find(a => a.id === id);
  if (agent && canHandOff(agent)) return <View style={stack}>
    <Text style={{ color: c.foreground, fontWeight: "600" }}>{agentLabel(agent)}</Text>
    <Text selectable {...selectionColorProps()} style={{ color: c.foregroundMuted }}>{agent.cwd}</Text>
    <View style={row}><Action c={c} label="改选源会话" disabled={busy} press={() => select(undefined)} /></View>
    <BriefEditor key={agent.id} {...props} agent={agent} />
  </View>;
  const matches = data.filter(a => (agentLabel(a) + a.cwd).toLowerCase().includes(query.trim().toLowerCase()));
  return <View style={stack}>
    <TextInput accessibilityLabel="搜索源会话" value={query} onChangeText={search} placeholder="搜索标题、模型或目录"
      placeholderTextColor={c.foregroundMuted} style={field(c)} />
    <Text style={{ color: c.foregroundMuted }}>可选空闲或报错的主会话。请先结束活动、后台工作和权限请求。</Text>
    {matches.slice(0, count).map(a => <Action c={c} key={a.id} press={() => select(a.id)} disabled={!canHandOff(a)}
      label={agentLabel(a) + " · " + a.status} />)}
    {!matches.length && <Text style={{ color: c.foregroundMuted }}>没有匹配的会话</Text>}
    {matches.length > count && <Action c={c} label="显示更多" press={() => more(count + 12)} />}
  </View>;
}

type EditorProps = SourceProps & { agent: PaseoAgent };
function BriefEditor(props: EditorProps) {
  const { ctx, source, agent } = props;
  const { data, error } = useRead(() => readBrief(ctx.api(source), agent));
  if (!data) return <Text style={{ color: ctx.c.foregroundMuted }}>
    {error ? "无法读取原始消息，请检查连接和会话状态后刷新。" : "正在提取近期进度…"}
  </Text>;
  return <Editor {...props} brief={data} />;
}

function Editor(props: EditorProps & { brief: Awaited<ReturnType<typeof readBrief>> }) {
  const { ctx, source, brief, busy } = props;
  const { c } = ctx;
  const [draft, edit] = useState(brief.text);
  const [target, choose] = useState("");
  const [copy, setCopy] = useState("");
  const [locked, lock] = useState(false);
  return <View style={{ gap: 14 }}>
    <Text style={{ color: c.foreground, fontWeight: "700" }}>02　核对交接稿</Text>
    <Text style={{ color: c.foregroundMuted, lineHeight: 20 }}>
      首条要求和近期消息节选，可能遗漏上下文。请补充下一步并检查敏感信息。附件、工具输出与凭据无需转交。
    </Text>
    <TextInput accessibilityLabel="交接稿" editable={!busy && !locked} multiline scrollEnabled value={draft}
      onChangeText={v => { edit(v); setCopy(""); }} style={{ ...field(c), height: 270, lineHeight: 21, textAlignVertical: "top" }} />
    <View style={row}>
      <Action c={c} label="复制交接稿" disabled={!draft.trim()} press={() => {
        void copyText(draft).then(() => setCopy("已复制"), () => setCopy("复制失败，请手动选择文字"));
      }} />
      <Text style={{ color: c.foregroundMuted }}>{draft.length} 字　{copy}</Text>
    </View>
    <Text style={{ color: c.foreground, fontWeight: "700" }}>03　交给哪台电脑</Text>
    <Hosts ctx={ctx} exclude={source} selected={target} choose={id => { if (!busy && !locked) choose(id); }} />
    {!!target && <Target key={target} {...props} target={target} draft={draft} lock={lock} />}
  </View>;
}

function Target({ ctx, source, agent, target, draft, brief, busy, setBusy, lock }: EditorProps & {
  target: string; draft: string; brief: { revision: string }; lock(value: boolean): void;
}) {
  const { c } = ctx;
  const { data, error } = useRead(async () => {
    const api = ctx.api(target);
    const [agents, engines, spaces] = await Promise.all([
      sessions(api), providers(api).catch(() => []),
      api.workspaces.list({ page: { limit: 100 } }).then(p => p.entries.map(w => w.workspaceDirectory || w.projectRootPath)).catch(() => []),
    ]);
    return { agents, engines, paths: [...spaces, ...agents.map(a => a.cwd)] };
  });
  const [manual, change] = useState<string>();
  const [route, select] = useState<Destination>();
  const [notice, note] = useState("");
  const [sent, done] = useState("");
  const [unknown, uncertain] = useState(false);
  const submitting = useRef(false);
  if (!data) return <Text style={{ color: c.foregroundMuted }}>{error ? "目标读取失败，请检查连接或复制交接稿。" : "正在查询目标目录和引擎…"}</Text>;
  const cwd = manual ?? mappedDirectory(agent.cwd, data.paths);
  const peer = ctx.hosts.find(h => h.serverId === target);
  const submit = async () => {
    if (!route || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    note("");
    try {
      const id = await deliver({ api: ctx.api(source), host: source, agent, revision: brief.revision },
        ctx.api(target), route, draft, "handoff-" + Date.now() + "-" + Math.random().toString(36).slice(2));
      done(id);
      lock(true);
    } catch (e) {
      if (e instanceof Error && e.name === "HandoffCheckFailed") { note(e.message); submitting.current = false; }
      else { uncertain(true); lock(true); }
    } finally { setBusy(false); }
  };
  if (sent) return <View style={stack}>
    <Text selectable {...selectionColorProps()} style={{ color: c.statusSuccess }}>已提交至 {peer?.label} · {sent.slice(0, 8)}，请在目标会话查看执行情况。</Text>
    {ctx.navigation && <Action c={c} active label="打开接手会话" press={() => ctx.navigation?.openAgent({ serverId: target, agentId: sent })} />}
  </View>;
  if (unknown) return <Text style={{ color: c.statusWarning }}>未确认送达，已停止重试。请先查看目标电脑的会话，避免重复提交。</Text>;
  const valid = validDirectory(cwd);
  const candidates = data.agents.filter(a => canReceive(a) && sameDirectory(a.cwd, cwd));
  return <View style={stack}>
    <Text style={{ color: c.foregroundMuted }}>目标工作目录 · 请核对文件已同步，Git 分支和本机环境可能不同。</Text>
    <TextInput accessibilityLabel="目标工作目录" editable={!busy} value={cwd} style={field(c)} autoCapitalize="none"
      autoCorrect={false} placeholder="填写目标电脑的绝对路径" placeholderTextColor={c.foregroundMuted}
      onChangeText={p => { change(p); select(undefined); note(""); }} />
    {valid && !data.paths.some(p => sameDirectory(p, cwd)) &&
      <Text style={{ color: c.statusWarning }}>目标工作区列表里没有这个目录，请确认路径在目标机上存在。</Text>}
    <Text style={{ color: c.foreground, fontWeight: "600" }}>新建会话 · 使用目标端默认模型</Text>
    <View style={row}>
      {data.engines.map(provider => <Action c={c} key={provider} label={provider} disabled={busy || !valid}
        active={route && "provider" in route && route.provider === provider} press={() => select({ host: target, cwd, provider })} />)}
      {!data.engines.length && <Text style={{ color: c.foregroundMuted }}>没有可用引擎，请检查目标机登录状态。</Text>}
    </View>
    <Text style={{ color: c.foreground, fontWeight: "600" }}>或选择同目录空闲会话</Text>
    {candidates.map(a => <Action c={c} key={a.id} label={agentLabel(a)} disabled={busy || !valid}
      active={route && "agent" in route && route.agent.id === a.id} press={() => select({ host: target, cwd, agent: a })} />)}
    {!candidates.length && <Text style={{ color: c.foregroundMuted }}>未找到同目录的空闲会话</Text>}
    {route && <View style={{ ...stack, padding: 14, borderRadius: 14, backgroundColor: c.surface1 }}>
      <Text style={{ color: c.foreground, fontWeight: "600" }}>
        {peer?.label} · {"agent" in route ? agentLabel(route.agent) : "新建 " + route.provider}
      </Text>
      <Text selectable {...selectionColorProps()} style={{ color: c.foregroundMuted }}>{route.cwd}</Text>
      <Text style={{ color: c.foregroundMuted }}>发送后目标会话会开始工作。引擎可用不代表有剩余额度，同一账号可能共用额度。</Text>
      <Action c={c} active label={busy ? "正在核对并提交…" : "确认发送并接手"} disabled={busy || !draft.trim() || peer?.status !== "online"} press={submit} />
    </View>}
    {!!notice && <Text style={{ color: c.statusWarning }}>{notice}</Text>}
  </View>;
}
