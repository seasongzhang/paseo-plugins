import { createContext, useCallback, useContext } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";

/** genui's own plugin RPC. */
export type GenUiRpc = PluginClientContext["rpc"];

/**
 * genui's RPC for a block embedded inside another plugin's surface (the Tasks
 * details): the SDK's `useRpc` would invoke the embedding plugin's handlers,
 * so an embed supplies genui's own `client.rpc` here instead.
 */
export const GenUiRpcContext = createContext<GenUiRpc | null>(null);

export function useGenUiRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
  contract: PluginRpcContract<InputSchema, OutputSchema>,
): (input: ZodInput<InputSchema>) => Promise<ZodOutput<OutputSchema>> {
  const own = useContext(GenUiRpcContext);
  // The SDK hook must run in the same order on every render; its provider belongs to
  // whichever plugin surface we render in, and its result is ignored when an embed
  // supplied genui's own RPC.
  const sdk = useRpc(contract);
  return useCallback(
    (input: ZodInput<InputSchema>) => {
      if (own !== null) return own(contract, input);
      return sdk(input);
    },
    [own, contract, sdk],
  );
}
