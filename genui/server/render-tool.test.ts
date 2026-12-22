import { describe, expect, it } from "vitest";
import { AGENT_INSTRUCTIONS } from "../shared/instructions";
import { renderUiTool } from "./render-tool";

function context() {
  const calls = { ref: 0, append: 0 };
  const paseo = {
    agents: {
      ref() {
        calls.ref += 1;
        return {
          timeline: {
            append() {
              calls.append += 1;
              throw new Error("render_ui must not write to the timeline");
            },
          },
        };
      },
    },
  };
  return { ctx: { agent: { id: "agent-test" }, paseo } as never, calls };
}

describe("render_ui validation-only tool", () => {
  const valid = `Card("Estimate", [Text("ok")])`;
  const onlyButtons = `Card("Pick one", [Button("A"), Other()])`;

  it("accepts a spec without the deprecated answer field", () => {
    expect(renderUiTool.input.safeParse({ spec: valid }).success).toBe(true);
    expect(renderUiTool.input.safeParse({ spec: valid, answer: "old callers still work" }).success).toBe(true);
  });

  it("validates without appending anything and tells the agent to put the block in its final reply", async () => {
    const { ctx, calls } = context();
    const result = await renderUiTool.execute({ spec: valid }, ctx);
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("Nothing has been shown to the user");
    expect(result.text).toContain("FINAL assistant message");
    expect(result.text).toContain("exact validated spec");
    expect(result.text).not.toContain("Shown to the user.");
    expect(calls).toEqual({ ref: 0, append: 0 });
  });

  it("ignores a legacy answer value", async () => {
    const { ctx, calls } = context();
    const result = await renderUiTool.execute({ spec: valid, answer: "legacy" }, ctx);
    expect(result.isError).toBeUndefined();
    expect(result.text).not.toContain("legacy");
    expect(calls.append).toBe(0);
  });

  it("returns compile errors as an error result and still does not write to the timeline", async () => {
    const { ctx, calls } = context();
    const result = await renderUiTool.execute({ spec: `Card("broken", [` }, ctx);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Validation failed");
    expect(result.text).not.toContain("Nothing was shown");
    expect(calls).toEqual({ ref: 0, append: 0 });
  });

  it("passes a valid button-only card with a hint instead of rejecting it", async () => {
    const { ctx, calls } = context();
    const result = await renderUiTool.execute({ spec: onlyButtons }, ctx);
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("Hint:");
    expect(calls).toEqual({ ref: 0, append: 0 });
  });

  it("teaches agents that the final reply is the only display path", () => {
    expect(AGENT_INSTRUCTIONS).toContain("The reply itself is the only place a card can be shown");
    expect(AGENT_INSTRUCTIONS).toContain("only validates a spec and shows nothing");
    expect(AGENT_INSTRUCTIONS).not.toContain("checks a spec before showing it");
  });
});
