import { z } from "zod";
import { DeletionRequest } from "../../../memory/delete-from-memory";
import { isSourceOn } from "../../../memory/sources";
import { recordToldLife, TellLife } from "../../../memory/told-life";
import {
  Fix,
  FORWARD_KINDS,
  forward,
} from "../../../sources/voice-server/voice-server-corrections";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "../../change-directory-entry";
import { correctByHisWord, isHisOnly } from "../../correct-matter";
import { deleteFromMemoryAndTodoItems } from "../../deletion-door";
import { NOT_HIS } from "../mcp-tool";
import { connectorWriteOf, sharedWrite } from "./shared-write";

// What he says goes into Life, on his word: his corrections (`correct_memory`), his deletions (`delete_from_memory`,
// `memory/delete-from-memory.ts`, a preview first), what he tells Life to keep and his directory.

/** His words of this ask, verbatim, as the door takes them. */
const SAID_AT_DOOR = z.string().min(1).max(8000);

/** What on a matter is his word alone, never the caretaker's fix: the correction kind and what it decides. */
const HIS_WORD_ALONE: Record<string, string> = {
  "decision-dismissed": "a question not worth asking",
  deferred: "a Later on his inbox",
  "matter-feedback": "whether a matter was worth it",
  "matter-holder": "who moves next on a matter",
  "matter-later": "when a matter comes back",
};

const MEMORY_CORRECTION = z.record(z.string(), z.unknown());
const CORRECTION_KINDS = z.enum(["memory", ...FORWARD_KINDS]);

/**
 * One correction he asked for: one of the voice server's four (the connector's alone), or one to Life's memory (one on
 * a whole matter by its id, and any important mark, icon or project: his word alone, `isHisOnly`; what decides a matter
 * never the caretaker's). Returns the lines written.
 */
export const CORRECT_MEMORY = sharedWrite({
  access: "write",
  connector: { fields: { kind: CORRECTION_KINDS }, omit: ["said"] },
  door: {
    fields: { correction: MEMORY_CORRECTION, said: SAID_AT_DOOR },
    omit: [...Object.keys(Fix.shape), "kind"],
  },
  doorRoles: ["caretaker", "main"],
  input: Fix.extend({
    correction: MEMORY_CORRECTION.optional().describe(
      "memory: a Life correction as `bun life memory correct` takes it, e.g. {kind:'wrong', observations:['<obs_ or ep_ id>']}; on a whole matter, `matter` (its id) instead of `observations` or `steps`"
    ),
    kind: CORRECTION_KINDS.optional(),
    said: SAID_AT_DOOR.optional(),
  }),
  name: "correct_memory",
  run: async (a, caller) => {
    if (a.kind !== undefined && a.kind !== "memory") {
      await forward(a.kind, a);
      return `Done: ${a.kind}.`;
    }
    const { correction } = a;
    if (!correction) {
      throw new Error("Not done: give the `correction`.");
    }
    const hisAlone =
      caller.word === "complaint"
        ? HIS_WORD_ALONE[String(correction.kind)]
        : undefined;
    if (hisAlone) {
      throw new Error(`Not done: ${hisAlone} is his word.`);
    }
    if (caller.word === "agent" && isHisOnly(correction)) {
      throw new Error(NOT_HIS);
    }
    const { matter } = correction;
    const done = await correctByHisWord(
      correction,
      a.said === undefined ? undefined : caller.hisWords(a.said),
      caller.report
    );
    caller.acted({
      kind: "done",
      ...(typeof matter === "string" ? { matter } : {}),
    });
    return { done };
  },
  says: [
    'Change something he asked to. `memory`: a correction to Life\'s memory (a fact `wrong` or `outdated`, with its obs_ ids; on a whole matter by `matter`: done, dropped, reopened, who moves next, his Later, his feedback, goal or next step, icon, project), or a name he said of one conversation (`this-is` with `inConversation`); else `speaker`, `title`, `rename_person`, `merge_people`. These write; the matter kinds marked his token only refuse an agent. Each kind: `fetch("ask/correct_memory")`.',
    [
      "Change something, only when he asked for it. `memory` (`correction`): a fact wrong, kind `wrong`, or no longer true or already done, kind `outdated`, with its obs_ ids. On a whole matter, `matter` its id: kind `outdated` (he says it is done: Life closes every open step, those only a link or Life's reading ended included, its to-do items ticked, his words its note; with `outcome` `dropped`, he drops it: its to-do items removed, not ticked); `matter-reopened` (a closed matter he reopens: its ticked to-do items",
      'unticked, its facts open again; refused when open or when nothing of it can reopen); `matter-holder` (`holder` `owner`: his "I\'m handling it", Life starts nothing on it; `life`: his hand-back; `done` empty: it already was); `matter-later` (his Later: `until` an ISO time to come, off his list until then, or none: until something about it changes); `matter-feedback` (`feedback` `useful` or `not_useful`: whether it was worth his attention, as he said, Life weighing his next cards and arrivals on it by it;',
      "null takes his mark back); `matter-direction` (`goal` text and/or `nextStep` `{kind, text, waitsOn, context}`, `context` optional, Markdown as a card's, each `life:` link must open); `matter-icon` (`icon` a key, or null: Life picks again); `matter-project` (`project` a project id: the matter takes that project's context and coding repo); `matter-important`. The connector only: on a whole matter, and any mark, his token only (an agent's is refused); who moves next on it, when it comes back and whether it was worth it, never the caretaker's.",
      'On a card or question of his inbox, by its `ref`: his Later, kind `deferred` (`until` an ISO time to come, or none: Life\'s time), when his words put it off (never tell him to tap Later); kind `decision-dismissed` when his words dismiss one of Life\'s questions about who someone is ("I don\'t care", "skip"): never asked again; both his token only (the caretaker never may). When his words answer one of them, as his tap would (the person he means added first with `change_directory_entry` when not in his directory): a guessed person or a Contacts card, kind',
      "`same-person` from its `ref` to that person (a guess Life got right: kind `this-is`, `person` its `ref`, `nameOrHandle` its first name); a name, kind `this-is` for each of its names (`nameOrHandle`) with `person` that person; `tell_life` alone leaves it asked. A name he said of one conversation (the David of that call is X): kind `this-is` with `inConversation` (`<source>|<unit key>`), so it reads so only there, never every person of that name. The connector only: `speaker` (who said",
      "a voice or a turn), `title` (a conversation's title), `rename_person`, `merge_people`. Returns the lines written.",
    ].join(" "),
  ],
});

export const DELETE_FROM_MEMORY = sharedWrite({
  access: "write",
  doorRoles: ["main"],
  input: DeletionRequest,
  isHisOnly: true,
  name: "delete_from_memory",
  run: async (request, caller) => {
    const done = await deleteFromMemoryAndTodoItems({
      ...request,
      said: caller.hisWords(request.said),
    });
    caller.acted({ kind: "done" });
    return done;
  },
  says: [
    'Delete from his memory, only what he asked: a preview first (no `confirm`: nothing is written; it says what would be lost and the `confirm` to repeat), then the same set with its `confirm` (another set is previewed again). `refs` go whole, `cuts` take words inside one line, `about` finds by search (previewed only). `withSources` when his word covers the apps\' stores too. A person, project or area: `change_directory_entry`. What each reaches: `fetch("ask/delete_from_memory")`.',
    [
      "Delete from his memory, only what he asked. `refs` what goes whole (a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn's ref, a file:…, a matter, a card, one of his instructions by its ins_…, his ask on the Life thread, thread:<id> (that entry and its files alone; a spoken ask's recording stays in memory)), `cuts` words inside one line (its `ref` and a `quote` of them), or `about` anything about this (found by search, previewed only). `withSources` when his word covers the copies in the apps' stores too (raw text in the voice",
      "server, the archive and backups stay until code can purge it). With no `confirm`, nothing is written: its answer is what it would lose (`refs` one line each, `reaches`: the cards withdrawn, the facts, the matters, the to-do items and the units read again, the personas, history months and situations redone), its `cuts`' places, the `days` read again, and the `confirm` to repeat. A `confirm` of another set is previewed again, never written. A person, project or",
      "area is his directory's: `change_directory_entry`.",
    ].join(" "),
  ],
});

// What he tells Life in a chat, only while the `told-life` source is on: off, nothing would read it.
export const TELL_LIFE = sharedWrite({
  access: "reversible",
  doorRoles: ["main"],
  input: TellLife,
  isHisOnly: true,
  isOffered: () => isSourceOn("told-life"),
  name: "tell_life",
  run: ({ asked, said }, caller) => {
    recordToldLife(caller.hisWords(said), asked);
    caller.acted({ kind: "done" });
    return Promise.resolve("Kept: Life reads it at the night's run.");
  },
  says: 'His token only at the connector. Keep what the owner tells Life, only when he asked it to remember ("remember that…", an interview he asked for): `said`, his own words, verbatim, never a summary, and `asked`, the question he answered, if any. Life reads it with the rest of his day, at the night\'s run.',
});

// His directory, by his words: always on (it needs no source), his token only like `tell_life`.
export const CHANGE_DIRECTORY_ENTRY = sharedWrite({
  access: "reversible",
  doorRoles: ["main"],
  input: DirectoryEntryChange,
  isHisOnly: true,
  name: "change_directory_entry",
  run: async ({ said, ...change }, caller) => {
    const done = await changeDirectoryEntry({
      ...change,
      said: caller.hisWords(said),
    });
    caller.acted({ kind: "done" });
    return done;
  },
  says: [
    'His token only. Change his directory (truth/: people, organizations, projects, areas, goals, what Life may keep, who he is): one entry, `add` or `edit`, or a goal `remove`d or `reorder`ed; refused, changing nothing, when his directory would not stay consistent. Fields per kind: `fetch("ask/change_directory_entry")`.',
    [
      "Change his directory (truth/: his people, organizations, projects, areas and goals, and what Life may keep), one change: `kind` person, organization, project, area, goal, may_keep or me; `action` add or edit (a goal also `remove` and `reorder`). A person: `name`, `relation`, `aliases`, `handles` (added to the ones there), `languages` (the languages they read, BCP 47 codes in order, replacing the list there: on his own entry `me`, what is never translated for him),",
      "`pictureFrom` (whose picture shows: `contacts`, a source's name, or `none`). An organization: the same but `languages`, and `domains` and `projects` (added), `people` (each `{id, role,",
      "until?}`: his word on that one, replacing their role; `until` a year or a day once they left). A project: `name`, `area` (an id), `status`, `repos` and `people` (added); pure context, it starts no agent. An area: `name`. A goal: `text` with the project ids it serves in backticks, added last in his order, or `number` to replace one;",
      "`remove` with `number` (only once he said yes to removing it); `reorder` with `order`, every goal's number once in his new order. may_keep: `text`, what Life may and may not keep, replacing it. me (`edit`): `text`, who he is (me.md's first paragraph), or `called`, what Life calls him; one per change. `id` names the entry (a new one: from `name`). An edit replaces that whole entry (comments inside it are",
      "dropped; the data repo's git has the old one). It never deletes an entry but a goal, nor changes more than that one entry or his goals' list; checked on a copy first, it is refused, changing nothing, when his directory would not stay consistent. Returns what changed.",
    ].join(" "),
  ],
});

export const HIS_WORD_TOOLS = [
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
  CHANGE_DIRECTORY_ENTRY,
].map(connectorWriteOf);
