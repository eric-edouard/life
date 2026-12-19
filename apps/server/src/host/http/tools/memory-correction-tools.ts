import { z } from "zod";

import { notDone } from "../../../core/refused";
import { DeletionRequest } from "../../../memory/corrections/delete-from-memory";
import {
  Fix,
  FORWARD_KINDS,
  forward,
} from "../../../sources/voice-server/voice-server-corrections";
import { deleteFromMemoryAndTodoItems } from "../../acts/deletion-door";
import { correctByHisWord, isHisOnly } from "../../matters/correct-matter";
import { notHis } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// His corrections to his memory, on his word (`correct_memory`), and his deletions from it (`delete_from_memory`,
// `memory/corrections/delete-from-memory.ts`, a preview first).

/** His words of this ask, verbatim, as the agent tool server takes them. */
const OWNER_WORDS_AT_AGENT_TOOL = z.string().min(1).max(8000);

const MEMORY_CORRECTION = z.record(z.string(), z.unknown());
const CORRECTION_KINDS = z.enum(["memory", ...FORWARD_KINDS]);

/**
 * One correction he asked for: one of the voice server's four (the connector's alone), or one to Life's memory (one on
 * a whole matter by its id: his word alone, `isHisOnly`). Returns the lines written.
 */
const MEMORY_CORRECTION_DESCRIBED = MEMORY_CORRECTION.describe(
  "memory: a Life correction as `bun life memory correct` takes it, e.g. {kind:'wrong', observations:['<obs_ or ep_ id>']}; on a whole matter, `matter` (its id) instead of `observations` or `steps`"
);

export const CORRECT_MEMORY = sharedWrite({
  access: "write",
  connector: { fields: { kind: CORRECTION_KINDS }, omit: ["said"] },
  agentTool: {
    fields: {
      correction: MEMORY_CORRECTION_DESCRIBED,
      said: OWNER_WORDS_AT_AGENT_TOOL,
    },
    omit: [...Object.keys(Fix.shape), "kind"],
  },
  allowedAgentRoles: ["main"],
  input: Fix.extend({
    correction: MEMORY_CORRECTION_DESCRIBED.optional(),
    kind: CORRECTION_KINDS.optional(),
    said: OWNER_WORDS_AT_AGENT_TOOL.optional(),
  }),
  name: "correct_memory",
  run: async (a, caller) => {
    if (a.kind !== undefined && a.kind !== "memory") {
      await forward(a.kind, a);
      return `Done: ${a.kind}.`;
    }
    const { correction } = a;
    if (!correction) {
      throw notDone("give the `correction`.");
    }
    if (caller.can.word === "agent" && isHisOnly(correction)) {
      throw notHis();
    }
    const { matter } = correction;
    const done = await correctByHisWord(
      correction,
      a.said === undefined ? undefined : caller.hisWords(a.said),
      caller.report
    );
    // A correction that wrote nothing (an unchanged holder) leaves no receipt.
    if (Array.isArray(done) && done.length === 0) {
      return { done };
    }
    caller.acted({
      kind: "done",
      what: correctionReceiptOf(correction),
      ...(typeof matter === "string" ? { matter, ref: matter } : {}),
    });
    return { done };
  },
  says: [
    'Correct Life\'s memory on the owner\'s word (`correction`). A fact: `wrong` or `outdated`, with its obs_ ids. A whole Matter (`matter`): he is handling it, `matter-holder` `holder: "owner"` (`life` hands it back); done, `outdated`; dropped, `outdated` with `outcome: "dropped"`; `matter-reopened`; `matter-later`. "I\'m handling it" is never done or dropped. One conversation\'s name for someone: `this-is` with `inConversation`. A paired agent is refused on a Matter. On the connector, `kind` also fixes a `speaker`, a `title`, or renames or merges voice people.',
    [
      "Change something, only when he asked for it. `memory` (`correction`): a fact wrong, kind `wrong`, or no longer true or already done, kind `outdated`, with its obs_ ids. On a whole matter, `matter` its id: kind `outdated` (he says it is done: Life closes every open step, those only a link or Life's reading ended included, its to-do items ticked, his words its note; with `outcome` `dropped`, he drops it: its to-do items removed, not ticked); `matter-reopened` (a closed matter he reopens: its ticked to-do items",
      "unticked, its facts open again; this request writes matter events and a fact restoration, never a matter-reopened correction; refused when open or missing); `matter-holder` (`holder` `owner`: his \"I'm handling it\", Life starts nothing on it; `life`: his hand-back; `done` empty: it already was); `matter-later` (his Later: `until` an ISO time to come, off his list until then, or none: until something about it changes). On a whole matter, his own word only: his token, or the main session on his words; an agent's is refused.",
      'On a card or question of his inbox, by its `ref`: his Later, kind `deferred` (`until` an ISO time to come, or none: Life\'s time), when his words put it off (never tell him to tap Later); kind `owner-request-dismissed` when his words dismiss one of Life\'s questions about who someone is ("I don\'t care", "skip"): never asked again; both his own word only, as on a whole matter. When his words answer one of them, as his tap would (the person he means added first with `change_directory_entry` when not in his directory): a guessed person or a Contacts card, kind',
      "`same-person` from its `ref` to that person (a guess Life got right: kind `this-is`, `person` its `ref`, `nameOrHandle` its first name); a name, kind `this-is` for each of its names (`nameOrHandle`) with `person` that person; `save_owner_words_to_memory` alone leaves it asked. A name he said of one conversation (the David of that call is X): kind `this-is` with `inConversation` (`<source>|<unit key>`), so it reads so only there, never every person of that name. The connector only: `speaker` (who said",
      "a voice or a turn), `title` (a conversation's title), `rename_person`, `merge_people`. Returns the lines written.",
    ].join(" "),
  ],
});

/** The receipt's line of a correction that wrote: what it did, as he reads it. */
export function correctionReceiptOf(c: Record<string, unknown>) {
  const onMatter = typeof c.matter === "string";
  switch (c.kind) {
    case "outdated":
      if (!onMatter) {
        return "Marked a fact as no longer true";
      }
      return c.outcome === "dropped"
        ? "Dropped a matter"
        : "Closed a matter as done";
    case "wrong":
      return "Corrected a fact";
    case "matter-reopened":
      return "Reopened a matter";
    case "matter-holder":
      return c.holder === "owner"
        ? "Marked a matter as yours to handle"
        : "Handed a matter back to Life";
    case "matter-later":
      return "Put a matter off";
    case "deferred":
      return "Put a card off";
    case "owner-request-dismissed":
      return "Dismissed a question";
    default:
      return "Corrected your memory";
  }
}

export const DELETE_FROM_MEMORY = sharedWrite({
  access: "write",
  allowedAgentRoles: ["main"],
  input: DeletionRequest,
  isHisOnly: true,
  name: "delete_from_memory",
  run: async (request, caller) => {
    // Only a deletion that stands leaves a receipt (a preview, or a `confirm` of another set, deletes nothing), kept
    // even when his list app then refuses removing its to-do items.
    return await deleteFromMemoryAndTodoItems(
      { ...request, said: caller.hisWords(request.said) },
      () => caller.acted({ kind: "done", what: "Deleted from your memory" })
    );
  },
  says: [
    "Delete from his memory, only what he asked: a preview first (no `confirm`: nothing is written; it says what would be lost and the `confirm` to repeat), then the same set with its `confirm` (another set is previewed again). `refs` go whole, `cuts` take words inside one line, `about` finds by search (previewed only). `withSources` when his word covers the apps' stores too. A person, project or area: `change_directory_entry`.",
    [
      "Delete from his memory, only what he asked. `refs` what goes whole (a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn's ref, a file:…, a matter, a card, one of his instructions by its ins_…, his ask on the Life thread, thread:<id> (that entry and its files alone; a spoken ask's recording stays in memory)), `cuts` words inside one line (its `ref` and a `quote` of them), or `about` anything about this (found by search, previewed only). `withSources` when his word covers the copies in the apps' stores too (raw text in the voice",
      "server, the archive and backups stay until code can purge it). With no `confirm`, nothing is written: its answer is what it would lose (`refs` one line each, `reaches`: the cards withdrawn, the facts, the matters, the to-do items and the units read again, the personas, history months and situations redone), its `cuts`' places, the `days` read again, and the `confirm` to repeat. A `confirm` of another set is previewed again, never written. A person, project or",
      "area is his directory's: `change_directory_entry`.",
    ].join(" "),
  ],
});
