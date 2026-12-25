/**
 * Paseo Graph & Tables plugin client entry.
 *
 * Re-implements Beluga's (https://github.com/beluga-labs/beluga) interactive view
 * and graph UI inside Paseo's cross-platform plugin surface architecture.
 */
import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { GraphTablesSettingsScreen } from "./client/settings-screen";
import {
  DataViewRenderer,
  GenUiSegmentRenderer,
  MarkdownSegmentRenderer,
  ToolBadgeRenderer,
} from "./client/timeline-renderers";
import {
  createAssistantTransformer,
  dataViewSegmentSchema,
  genuiSegmentSchema,
  markdownSegmentSchema,
  toolBadgeSchema,
  transformShowViewToolCall,
} from "./client/timeline-transform";
import { ViewsWorkspacePanel } from "./client/views-panel";
import { FullViewerScreen } from "./client/viewer-screen";
import { getViewerEntry, registerFullScreenOpener } from "./client/viewer-store";
import { pluginSettings } from "./shared/settings";

export default function contribute(client: PluginClientContext) {
  // Off until the daemon's settings answer: the schema default is true, and
  // starting true would upgrade a plain table on the first message of a
  // client whose saved setting is false (and could steal a ```ui reply before
  // the answer lands). A failed read leaves tables to the host markdown.
  let upgradeMarkdownTables = false;
  const settingsRead = settingsRpc(pluginSettings.id).read;

  const readSettings = () =>
    client
      .rpc(settingsRead, {})
      .then((result) => {
        if (result.status === "ready") {
          const parsed = pluginSettings.schema.safeParse(result.values);
          if (parsed.success) {
            upgradeMarkdownTables = parsed.data.upgradeMarkdownTables;
          }
        }
        return undefined;
      })
      .catch(() => {
        // Leave the current value if settings read fails before daemon sync
      });

  void readSettings();
  // Settings changes from the Settings screen (or another client) arrive as a
  // daemon push; without this, toggling the switch only took effect after a
  // plugin reload.
  const settingsObservation = client.paseo.observeEvents(["status.plugin_settings_changed"]);
  const unsubscribeSettings = settingsObservation.subscribe({
    snapshot() {
      void readSettings();
    },
    update(message) {
      if (message.type !== "status") return;
      const payload = message.payload;
      if (payload.status === "plugin_settings_changed" && payload.settingsId === pluginSettings.id) {
        void readSettings();
      }
    },
  });

  client.addTimelineTransformer({
    id: "assistant-views",
    query: { itemType: "assistant_message" },
    transform: createAssistantTransformer(() => upgradeMarkdownTables),
  });

  client.addTimelineTransformer({
    id: "show-view-tool-calls",
    query: { itemType: "tool_call" },
    transform: transformShowViewToolCall,
  });

  client.addTimelineRenderer({
    kind: "gt-markdown",
    version: 1,
    schema: markdownSegmentSchema,
    Component: MarkdownSegmentRenderer,
  });

  client.addTimelineRenderer({
    kind: "gt-view",
    version: 1,
    schema: dataViewSegmentSchema,
    Component: DataViewRenderer,
  });

  client.addTimelineRenderer({
    kind: "gt-genui",
    version: 1,
    schema: genuiSegmentSchema,
    Component: GenUiSegmentRenderer,
  });

  client.addTimelineRenderer({
    kind: "gt-tool-badge",
    version: 1,
    schema: toolBadgeSchema,
    Component: ToolBadgeRenderer,
  });

  client.addScreen({
    id: "viewer",
    title: (params) => getViewerEntry(params.id)?.title ?? "Data view",
    Component: FullViewerScreen,
  });

  registerFullScreenOpener((id) => {
    client.openScreen({ screenId: "viewer", params: { id } });
  });

  client.addSettingsScreen({
    id: "graph-tables",
    title: "Graph & Tables",
    icon: "ChartNoAxesColumn",
    Component: GraphTablesSettingsScreen,
  });

  client.addWorkspacePanel({
    id: "views",
    title: "Views",
    icon: "ChartNoAxesColumn",
    locations: ["workspace", "explorer"],
    Component: ViewsWorkspacePanel,
  });

  client.addCommandCenterItem({
    id: "open-views",
    title: "Open Data Views panel",
    icon: "ChartNoAxesColumn",
    keywords: ["table", "chart", "graph", "diagram", "views"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("views");
    },
  });

  client.addCommandCenterItem({
    id: "open-settings",
    title: "Configure Graph & Tables",
    icon: "Settings2",
    keywords: ["table", "chart", "graph", "settings"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("graph-tables");
    },
  });

  client.addSlashCommand({
    name: "views",
    description: "Open the Data Views & Diagrams workspace panel",
    argumentHint: "",
    context: "workspace",
    onSubmit({ openPanel }) {
      openPanel("views");
    },
  });

  return () => {
    unsubscribeSettings();
    void settingsObservation.release();
    registerFullScreenOpener(null);
  };
}
