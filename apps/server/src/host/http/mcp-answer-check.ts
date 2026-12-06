import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askRevision } from "../../memory/card-revision";
import { editDraftByHand } from "../../memory/hand-edit";
import { isoDateTime } from "../../records/fields";
import { answerWithResult } from "../answer-result";
import { AFTER_ANSWER, afterAnswer } from "../answer-undo";
import { hisOnly, tool, WRITES } from "./mcp-tool";

/** Registers `answer_check`: his answer to a check `read_inbox` lists, or his own text for a draft card (`edit`). */
export function answerCheckTool(server: McpServer) {
  tool(
    server,
    "answer_check",
    [
      'His token only. Record his answer to a check `read_inbox` lists, as he gave it in this chat: `ref`, `options` (the ids he picked, by their `label`; none when he answered in words), `note`, and what the option `takes`. Life acts at once. His pick of a draft\'s `outgoing` option alone sends it. Alone: `options: ["later"]`, `edit`, `revise`, `rate` or `undo`. Each: `fetch("ask/answer_check")`; option marks: `fetch("ask/options")`.',
      "Record the owner's answer to a check `read_inbox` lists, only as he gave it in this chat: `ref`, `options` (the ids of the options he picked, matched by their `label`: one for Life's own checks; a decision may take several, or none when he answered in his own words, which go to its agent), `note` (his words, verbatim; on a new matter's or a your move's `start`, the goal he saw, so leave it out unless he restated the goal), and what the option `takes`: `person` (`person:<id>`, or a name Life knows), `name` (a new person's or organization's name), or `note`. Life acts on it at once and returns the lines written. A decision's asker is told; his pick of a draft's one `outgoing` option alone sends that draft, exactly, into its chat (only on his own answer in this chat); what the other option marks do: `fetch(\"ask/options\")`. Each alone: `options: [\"later\"]`, his Later (with `until`, his own time; without, Life picks; it shows as `later` in `read_thread`); a draft card's `edit: \"<his text>\"` (his own text for its draft: the card is replaced by its copy with it; returns `kind` `edited` and the new card's `ref`) or `revise: \"<his words>\"` (his \"Change something…\", to its agent; returns `kind` `revising`); on an answered card, `rate` or `undo` as `read_thread` offers them (`undo` first deletes a sent message for everyone where its chat allows it now: `changed.deleted`).",
    ],
    z.object({
      name: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(
          "A new person's (or organization's) name, where the option takes a name"
        ),
      note: z.string().min(1).max(4000).optional(),
      options: z.array(z.string()).default([]),
      person: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("person:<id>, or a name Life knows"),
      ref: z.string().describe("The check's `ref`"),
      until: isoDateTime
        .optional()
        .describe("With `later`: his own time, in the future"),
      ...AFTER_ANSWER,
      edit: z.string().min(1).max(4000).optional(),
      revise: z.string().trim().min(1).max(2000).optional(),
      value: z.looseObject({ kind: z.string() }).optional(),
    }),
    hisOnly(({ edit, rate, ref, revise, undo, value, ...a }, _agent, call) => {
      if (edit || revise) {
        // His edit or change comes alone: never silently beside a pick, an undo, a mark or a value.
        if (
          (edit && revise) ||
          a.options.length > 0 ||
          a.note ||
          a.person ||
          a.name ||
          a.until ||
          undo ||
          rate !== undefined ||
          value
        ) {
          throw new Error("Not done: `edit` or `revise` comes alone.");
        }
        return Promise.try(() =>
          revise
            ? askRevision(ref, revise)
            : { kind: "edited", ref: editDraftByHand(ref, edit ?? "") }
        );
      }
      if (undo || rate !== undefined) {
        return afterAnswer(ref, { rate, undo });
      }
      // Declared once with the asks contract, so a typed answer (a person, a channel switch) never changes the arguments.
      if (value) {
        throw new Error(
          `Not done: \`value\` (${value.kind}) is not built yet.`
        );
      }
      return answerWithResult(ref, a, call);
    }),
    WRITES
  );
}
