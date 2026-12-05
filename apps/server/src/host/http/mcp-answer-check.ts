import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { askRevision } from "../../memory/card-revision";
import { editDraftByHand } from "../../memory/hand-edit";
import { isoDateTime } from "../../records/fields";
import { AFTER_ANSWER, afterAnswer, answerWithResult } from "../answer-result";
import { NOT_HIS, tool, WRITES } from "./mcp-tool";

/** Registers `answer_check`: his answer to a check `read_inbox` lists, or his own text for a draft card (`edit`). */
export function answerCheckTool(server: McpServer) {
  tool(
    server,
    "answer_check",
    'Record the owner\'s answer to a check `read_inbox` lists, only as he gave it in this chat: `ref`, `options` (the option ids he picked: one for Life\'s own checks; a decision may take several, or none when he answered in his own words, which go to its agent), `note` (his words, verbatim; on a new matter\'s `start`, the goal he saw), and what the option `takes`: `person` (`person:<id>`, or a name Life knows), for a voice `person` or `name` (a new person\'s name), or `note`. Life acts on it at once and returns the lines written. A decision: its asker is told, and his pick of a draft\'s one outgoing option alone sends that draft, exactly, into its chat (only on his own answer in this chat). His pick of an option marked `ends` alone is his word that the card\'s step, or its whole matter, is done: Life closes it (its to-do items ticked, its facts outdated). His pick of an option marked `looks` alone is his word that he did the card\'s step: Life looks for it done now (a payment in his accounts): seen, the card ends (`doneSeen`, with `paid`: the card\'s amount, `value` and `currency`, and `seenAt`, when Life saw it); not found, it is open again for a later check. An ending ("Is this done?"): `outdated` ("Yes, done") closes the step, `false` removes the link and the step stays open. A guessed person (asked only while an open matter rides on it): `this-is` ("Yes") keeps Life\'s guess as his word, `same-person` ("Someone else…") names who it is instead (`person`, or `name`), `not-relevant` ("I don\'t care") leaves it unasked for good, Life keeping its guess. A `contacts card` (`same-person`) or a name (`this-is`): it is that person from now on. A `same person`: `same-person` makes the two one, `not-this-person` keeps them apart (never asked again). An `at organization`: `yes` adds the person to the organization in his directory with the role the question shows, `not-at-organization` ("No") is never asked again. A voice: `is-them` ("Yes", to "Is this X?") names every turn of it as the guessed person, `this-is` ("Someone else…") names every turn of it in the voice server, `media` ("TV or video") is a voice from a screen, `not-relevant` ("Don\'t name") is not worth naming; `not-anyone-i-know` is still accepted, no longer offered. A new matter: `start` makes the goal he saw his and asks the desk to start an agent with it as its brief (its start stages come as it starts), `edit-goal` makes his `note` the goal and keeps the card for Start or Dismiss, `dismiss` never asks again for this matter. A your move: `done` ("Mark as done") ends its step by his word (the card is titled by its step; the last open one ends the matter), `start` ("Hand over", only while the card offers it) starts an agent on its matter as a new matter\'s Start does, `not-now` is his Later, `drop` ("Drop") is his word that its step won\'t be done and is no longer wanted: it ends the step as `done` does, recorded as dropped, its to-do items removed from his list rather than ticked. A draft card\'s `edit` (alone) is his own text for its one text draft, typed or dictated: the card is replaced by its copy with his text (the asker keeps it, the send sends exactly his text on his later pick) and its matter becomes his; returns `kind` `edited` and the new card\'s `ref`. A draft card\'s `revise` (alone) is his "Change something…": his words asking its agent to change the draft; the card stays, being redone (`revision`), until its agent\'s new card takes its place, or 10 minutes pass; returns `kind` `revising`. Any check: `later` (alone) is his Later: with `until`, his own time; without, Life picks until when (tomorrow 9:00, sooner before its deadline, or the time his `later` instruction names; on a matter with none of those, until something changes; `changed.until`), and it shows as `later` in `read_thread` until then. `rate` (`bad`, `okay`, `good`, or null to take it back) on the card `read_thread` offers it on ("How am I doing?"): his mark, the latest standing; on a card asked on a matter, also his feedback on that matter (bad: not useful, so its next cards arrive without a push). `undo` on a card he answered: his answer withdrawn and the card open again, while its agent has not taken it and it did nothing outside Life; a sent message is first deleted for everyone where its chat allows it now (never iMessage or mail), `changed.deleted` once its network confirmed.',
    z.object({
      name: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("A voice's new person: their name"),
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
    ({ edit, rate, ref, revise, undo, value, ...a }, agent, call) => {
      if (agent) {
        throw new Error(NOT_HIS);
      }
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
    },
    WRITES
  );
}
