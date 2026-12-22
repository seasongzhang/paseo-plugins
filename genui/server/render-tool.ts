import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { actionsOnly, specProblems } from "../shared/fallback";
import { loadAgentFile } from "./data-source";

/**
 * Validates a ui spec without writing anything to the timeline.
 *
 * Paseo's desktop "Collapse turns" view folds every timeline item between the user's
 * message and the last assistant_message (tools, thoughts, and plugin items appended by
 * a tool) into the turn summary. A card appended here during the work phase is therefore
 * hidden until that summary is expanded, while a ```ui block in the final assistant reply
 * stays visible because genui's transformer splits it out of that reply. So this tool only
 * checks the spec; the agent writes the validated block in its final reply.
 */
export const renderUiTool = defineAgentTool({
  name: "render_ui",
  title: "Validate UI",
  description:
    "Optional: validate a ui spec before you put it in your final reply. It does NOT show anything to the user. A ```ui block written in your final assistant reply is the only way to show a card; cards appended by a tool call during the work phase can be folded into the turn summary by Paseo's collapsed view. Use this tool only for specs likely to fail: unverified Load()/Snippet()/Image() paths, Changes()/Commits()/PullRequest(), or complex expressions. Plain cards need no validation: write them straight in the reply. If the spec has errors, fix them and call render_ui again without mentioning the validation or the retry to the user. After it passes, complete all other tool calls first, then in your FINAL assistant message write one plain answer sentence followed by the exact validated spec in a ```ui fenced block; do not send a separate closing message afterward.",
  input: z.object({
    spec: z.string().describe("The ui spec, without the ``` fence"),
    answer: z
      .string()
      .optional()
      .describe("Deprecated and ignored: put the plain answer sentence in your final reply instead."),
  }),
  async execute({ spec }, { agent, paseo }) {
    const checked = await specProblems(spec, (request) => loadAgentFile(paseo, agent.id, request.path, request));
    if (checked.problems.length > 0) {
      return {
        isError: true,
        text: `Validation failed. Fix these and call render_ui again; do not show this spec to the user or tell the user about the validation:\n${checked.problems.join("\n")}`,
      };
    }
    const hint =
      checked.roots !== null && actionsOnly(checked.roots)
        ? "\nHint: this spec contains only buttons. In the plain answer sentence before the block, state what each option does and the findings behind the choice."
        : "";
    return {
      text: `Validation passed. Nothing has been shown to the user yet. Complete all other tool calls first, then in your FINAL assistant message write one plain answer sentence followed by the exact validated spec in a \`\`\`ui fenced block. Do not send a separate closing message afterward, and do not repeat the card's content in the sentence.${hint}`,
    };
  },
});
