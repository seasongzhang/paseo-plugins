import type { ComponentType } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { GenUiFenceEmbedProps } from "./embed-registry";
import { AppBlockView, SpecBlockView } from "./live-ui";
import { GenUiRpcContext } from "./rpc-bridge";
import { openWorkspaceFile } from "./web";

/** Builds the embed renderer with genui's own RPC and audio playback bound. */
export function createGenUiFenceEmbed(
  client: PluginClientContext,
  playAudio: (dataUrl: string) => Promise<void>,
): ComponentType<GenUiFenceEmbedProps> {
  const rpc: PluginClientContext["rpc"] = (contract, input) => client.rpc(contract, input);
  return function GenUiFenceEmbed({
    code,
    language,
    complete,
    agentId,
    stateKey,
    theme,
    compact,
    platform,
    send,
  }: GenUiFenceEmbedProps) {
    if (language === "app") {
      return <AppBlockView html={code} complete={complete} theme={theme} platform={platform} />;
    }
    return (
      <GenUiRpcContext.Provider value={rpc}>
        <SpecBlockView
          code={code}
          complete={complete}
          stateKey={stateKey}
          scope={{ agentId }}
          send={send}
          openFile={platform === "web" ? openWorkspaceFile : null}
          playAudio={playAudio}
          theme={theme}
          compact={compact}
          platform={platform}
        />
      </GenUiRpcContext.Provider>
    );
  };
}
