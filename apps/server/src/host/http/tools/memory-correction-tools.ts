import { z } from "zod";

import { notDone } from "../../../core/refused";
import { DeletionRequest } from "../../../memory/delete-from-memory";
import { refuseSendControl } from "../../../memory/matters/instructions";
import {
  Fix,
  FORWARD_KINDS,
  forward,
} from "../../../voice-server/voice-server-corrections";
import { deleteFromMemoryAndTodoItems } from "../../acts/deletion-door";
import {
  setPendingDeletionThreadReads,
  submitPendingDeletion,
} from "../../acts/pending-deletions";
import { isOwnersApp } from "../../connector/tool-call";
import { deletionThreadReads } from "../../life-thread/life-thread";
import { correctByHisWord, isHisOnly } from "../../matters/correct-matter";
import { notHis } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// His corrections to his memory, on his word (`correct_memory`), and his deletions from it (`delete_from_memory`,
// `memory/delete-from-memory.ts`, a preview first).
setPendingDeletionThreadReads(deletionThreadReads);

/** His words of this ask, verbatim, as the agent tool server takes them. */
const OWNER_WORDS_AT_AGENT_TOOL = z.string().min(1).max(8000);

const MEMORY_CORRECTION = z.record(z.string(), z.unknown());
const CORRECTION_KINDS = z.enum(["memory", ...FORWARD_KINDS]);

/**
 * One correction he asked for: one of the voice server's four (the connector's alone), or one to Life's memory (one on
 * a whole matter by its id: his word alone, `isHisOnly`). Returns the lines written.
 */
const MEMORY_CORRECTION_DESCRIBED = MEMORY_CORRECTION.describe(
  "memory: a Life correction object, e.g. {kind:'wrong', observations:['<obs_ or ep_ id>']}; on a whole matter, `matter` (its id) instead of `observations` or `steps`"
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
  allowedAgentRoles: ["main", "worker"],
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
    if (
      caller.can.word === "agent" &&
      (caller.askedVia.via !== "session" || a.said === undefined) &&
      isHisOnly(correction)
    ) {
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
    'Correct Life\'s memory on the owner\'s word (`correction`). A fact: `wrong` or `outdated`, with its obs_ ids. A whole Matter (`matter`): {{owner}} is handling it, `matter-holder` `holder: "owner"` (`life` hands it back); done, `outdated`; dropped, `outdated` with `outcome: "dropped"`; `matter-reopened`; `matter-later`. "I\'m handling it" is never done or dropped. One conversation\'s name for someone: `this-is` with `inConversation`. A paired agent is refused on a Matter. On the connector, `kind` also fixes a `speaker`, a `title`, or renames or merges voice people.',
    [
      "Change something, only when {{owner}} asked for it. `memory` (`correction`): a fact wrong, kind `wrong`, or no longer true or already done, kind `outdated`, with its obs_ ids. On a whole matter, `matter` its id: kind `outdated` ({{owner}} says it is done: Life closes every open step, those only a link or Life's reading ended included, its to-do items ticked, {{owner}}'s words its note; with `outcome` `dropped`, {{owner}} drops it: its to-do items removed, not ticked); `matter-reopened` (a closed matter {{owner}} reopens: its ticked to-do items",
      "unticked, its facts open again; this request writes matter events and a fact restoration, never a matter-reopened correction; refused when open or missing); `matter-holder` (`holder` `owner`: {{owner}}'s \"I'm handling it\", Life starts nothing on it; `life`: {{owner}}'s hand-back; `done` empty: it already was); `matter-later` ({{owner}}'s Later: `until` an ISO time to come, off {{owner}}'s list until then, or none: until something about it changes). On a whole matter, {{owner}}'s own word only: {{owner}}'s token, or the main session on {{owner}}'s words; an agent's is refused.",
      "On a card or question of the open requests, by its `ref`: {{owner}}'s Later, kind `deferred` (`until` an ISO time to come, or none: Life's time), when {{owner}}'s words put it off (never tell {{owner}} to tap Later); kind `owner-request-dismissed` when {{owner}}'s words dismiss one of Life's questions about who someone is (\"I don't care\", \"skip\"): never asked again; both {{owner}}'s own word only, as on a whole matter. When {{owner}}'s words answer one of them, as {{owner}}'s tap would (the person {{owner}} means added first with `change_directory_entry` when not in {{owner}}'s directory): a guessed person or a Contacts card, kind",
      "`same-person` from its `ref` to that person (a guess Life got right: kind `this-is`, `person` its `ref`, `nameOrHandle` its first name); a name, kind `this-is` for each of its names (`nameOrHandle`) with `person` that person; `save_owner_words_to_memory` alone leaves it asked. A name {{owner}} said of one conversation (the David of that call is X): kind `this-is` with `inConversation` (`<source>|<unit key>`), so it reads so only there, never every person of that name. The connector only: `speaker` (who said",
      "a voice or a turn), `title` (a conversation's title), `rename_person`, `merge_people`. Returns the lines written.",
    ].join(" "),
  ],
});

/** The receipt's line of a correction that wrote: what it did, as he reads it. */
export function correctionReceiptOf(c: Record<string, unknown>) {
  const onMatter = typeof c.matter === "string";
  switch (c.kind) {
    case "outdated": {
      if (!onMatter) {
        return "Marked a fact as no longer true";
      }
      return c.outcome === "dropped"
        ? "Dropped a matter"
        : "Closed a matter as done";
    }
    case "wrong": {
      return "Corrected a fact";
    }
    case "matter-reopened": {
      return "Reopened a matter";
    }
    case "matter-holder": {
      return c.holder === "owner"
        ? "Marked a matter as yours to handle"
        : "Handed a matter back to Life";
    }
    case "matter-later": {
      return "Put a matter off";
    }
    case "deferred": {
      return "Put a card off";
    }
    case "owner-request-dismissed": {
      return "Dismissed a question";
    }
    default: {
      return "Corrected your memory";
    }
  }
}

export const DELETE_FROM_MEMORY = sharedWrite({
  access: "write",
  allowedAgentRoles: ["main", "worker"],
  input: DeletionRequest,
  isHisOnly: true,
  name: "delete_from_memory",
  run: async (request, caller) => {
    if (caller.can.word === "agent") {
      refuseSendControl([...request.refs, ...request.cuts.map((c) => c.ref)]);
    }
    const said = caller.hisWords(request.said, "consent");
    // A connected assistant (direct connector call or via `ask_life` into the main session) may preview,
    // but confirmation must happen on his own phone or Mac app.
    const needsOwnerCard =
      (caller.askedVia.via === "connector" && !isOwnersApp(caller)) ||
      (caller.askedVia.via === "session" &&
        caller.isAssistantWords?.(said) === true);
    if (needsOwnerCard && request.confirm !== undefined) {
      const preview = await deleteFromMemoryAndTodoItems(
        { ...request, confirm: undefined, said },
        deletionThreadReads,
        { mayRemoveSavedLine: false }
      );
      if (!("confirm" in preview) || preview.confirm !== request.confirm) {
        throw notDone(
          "confirmation digest did not match the current preview; preview again."
        );
      }
      const pending = await submitPendingDeletion(
        { ...request, said },
        preview.cardLines
      );
      caller.acted({ kind: "requestForOwner", requestForOwner: pending.ref });
      return pending;
    }
    // Only a deletion that stands leaves a receipt (a preview, or a `confirm` of another set, deletes nothing), kept
    // even when his list app then refuses removing its to-do items (`todoError`).
    return await deleteFromMemoryAndTodoItems(
      { ...request, said },
      deletionThreadReads,
      {
        mayRemoveSavedLine: caller.isHisPhone === true,
        onDeleted: () =>
          caller.acted({ kind: "done", what: "Deleted from your memory" }),
        onPlanned:
          caller.can.word === "agent"
            ? (refs) => refuseSendControl(refs)
            : undefined,
      }
    );
  },
  says: [
    "Only on {{owner}}'s explicit request. Search first if needed. Preview whole refs or cuts inside a message or turn, then repeat the exact request with its confirm. Originals and backups stay. For a person, project or area use change_directory_entry.",
    "Use refs for whole records (including ins_… or thread:<id>) and cuts for phrases. Check what the preview reaches, and tell {{owner}} every line of `cardLines` before the confirm. `unlinkedDrafts` are open drafts that recorded no source: read them, and say which seem to use it. Retained matches stay visible. Add only intended copies by ID to refs and preview again. A matter opening hides that matter. Never claim unresolved copies or originals were erased.",
  ],
});
