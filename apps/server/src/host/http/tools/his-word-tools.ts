import { z } from "zod";
import { recordOwnerChange } from "../../../core/owner-changes";
import { changeSetting, SettingChange } from "../../../core/settings";
import { DeletionRequest } from "../../../memory/delete-from-memory";
import { isSourceOn } from "../../../memory/sources";
import { recordToldLife, TellLife } from "../../../memory/told-life";
import { PhoneSetting } from "../../../records/main-session-wire";
import {
  Fix,
  FORWARD_KINDS,
  forward,
} from "../../../sources/voice-server/voice-corrections";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "../../change-directory-entry";
import { correctByHisWord, isHisOnly } from "../../correct-matter";
import { deleteFromMemoryAndTodoItems } from "../../deletion-door";
import { NOT_HIS } from "../mcp-tool";
import { connectorWriteOf, sharedWrite } from "./shared-write";

// What he says goes into Life, on his word: his corrections (`correct_memory`), his deletions (`delete_from_memory`,
// `memory/delete-from-memory.ts`, a preview first), what he tells Life to keep, his settings and his directory.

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
      "Change something, only when he asked for it: `memory` (a correction to Life's memory, e.g. a fact wrong, kind `wrong`, or no longer true or already done, kind `outdated`, with its obs_ ids; a matter he says is done: kind `outdated` with `matter`, its id (Life closes every open step, those only a link or Life's reading ended included: its observations, and its to-do items ticked); a matter he drops (it won't be done): the same with `outcome` `dropped` (its to-do items removed,",
      "not ticked); a closed matter he reopens: kind `matter-reopened` with `matter`, his token only (its ticked to-do items unticked, its facts open again; refused when open or when nothing of it can reopen); who moves next on a matter: kind `matter-holder` with `matter` and `holder` `owner` (he is handling it: Life starts nothing on it) or `life` (his hand-back), his token only (`done` empty: it already was); his Later on a whole open matter: kind `matter-later` with `matter` and",
      "`until` (ISO, a time to come: off his list until then) or no `until` (until something about it changes), his token only; whether a matter was worth his attention: kind `matter-feedback` with `matter` and `feedback` `useful`, `not_useful` or null (his mark taken back), his token only: Life weighs his next cards and arrivals on it by it; his goal or next step for a matter: kind `matter-direction`, `matter` its id, `goal` (text) and/or `nextStep` ({kind, text, waitsOn, context}:",
      "`context` optional, Markdown as a card's, each `life:` link must open); his icon for a matter: kind `matter-icon`, `matter` its id, `icon` a key or null (Life picks again), his token only; which project of his a matter is of: kind `matter-project`, `matter` its id, `project` a project id, his token only: the matter takes that project's context and coding repo), a name he said of one conversation (the David of that call is X): kind `this-is` with `inConversation` (`<source>|<unit key>`), so",
      "it reads so only there, never every person of that name; `speaker` (who said a voice or a turn), `title` (a conversation's title), `rename_person`, `merge_people`. These write.",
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
      "Delete from his memory, only for what he asked: a preview first, then the same set with its `confirm`. `refs` what goes whole (a unit_…, an obs_…, an ep_…, a msg:<source>|<id>, a turn's ref, a file:…, a matter, a card), `cuts` words inside one line (its `ref` and a `quote` of them), or `about` anything about this (found by search, previewed only: it never writes from `about` alone). `withSources` when his word covers the copies in the apps' stores too (raw text in the voice",
      "server, the archive and the backups stays as it is until code can purge it). With no `confirm`, nothing is written: its answer is what it would lose (`refs` one line each, `reaches`: the cards withdrawn, the facts, the matters, the to-do items and the units read again, the personas, history months and situations redone), its `cuts`' places, the `days` read again, and the `confirm` to repeat. A `confirm` of another set is previewed again, never written. A person, a project or",
      "an area is his directory's: `change_directory_entry`.",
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
  says: 'His token only. Keep what the owner tells Life, only when he asked it to remember ("remember that…", an interview he asked for): `said`, and `asked`, the question he answered, if any. Life reads it with the rest of his day, at the night\'s run.',
});

/**
 * His settings: the Mac's (his tap in his app when `said` is left out, at the connector), or one of his phone's
 * (`phone`, the door's), which his phone applies once the answer reaches it: never on words spoken to Life.
 */
export const CHANGE_SETTING = sharedWrite({
  access: "reversible",
  connector: { omit: ["phone"] },
  door: {
    fields: { said: z.string().min(1).max(2000) },
  },
  doorRoles: ["main"],
  input: SettingChange.extend({
    phone: PhoneSetting.optional(),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; left out: his tap in his app"
      ),
  }),
  isHisOnly: true,
  name: "change_setting",
  run: ({ phone, said, ...change }, caller) => {
    if (said !== undefined) {
      caller.hisWords(said);
    }
    if (phone && caller.isSpoken(said ?? "")) {
      throw new Error(
        "Not done: his phone sets a setting only from an answer in Ask Life; tell him to ask there."
      );
    }
    const isMacChange = Object.values(change).some((v) => v !== undefined);
    const now =
      isMacChange || !phone
        ? changeSetting(change, said ?? "his tap in his app")
        : {};
    if (isMacChange) {
      caller.acted({ kind: "done" });
    }
    if (change.aura) {
      caller.acted({ aura: change.aura, kind: "aura" });
    }
    if (!phone) {
      return Promise.resolve(now);
    }
    caller.acted({ kind: "setting", ...phone });
    recordOwnerChange({
      act: "setting",
      allowedBy: said ?? "",
      ref: `phone.${phone.key}`,
      what: `his phone's ${phone.key} set to ${JSON.stringify(phone.value)}, applied by his phone`,
    });
    return Promise.resolve({
      ...now,
      phone:
        phone.key === "face_id_before_send" && phone.value === "off"
          ? "Goes to his phone with your answer: it turns off once he confirms with his Face ID there. Say so."
          : "Goes to his phone with your answer, which applies it.",
    });
  },
  says: [
    "His app's token only, on his word: `monthlyUsd` (what Life may spend), `aura` (the edge's look), `payWith` (the apps he pays with), `backfillFrom` (the day the backfill reads from; `null` stops it) or `preferences` (his pacing; `null` resets a key). Returns the settings as they now stand. Each: `fetch(\"ask/change_setting\")`.",
    [
      "His app's token only, on his word: the monthly amount Life may spend, in billed dollars (`monthlyUsd`; his subscriptions don't count; past it, background work slows; one piece of work stops and asks at 2% of it), or the edge's look as his halo settings save it (`aura`, every value whole), or the apps he pays with (`payWith`, the whole list: each `{currency, app: {name, url}, payer?}`, `url` an https link into the app, `payer` a `project:` or `person:` ref of his directory",
      "when he pays as it, absent for himself; a payment card in that currency for that payer shows the app), or the local day the backfill reads his history from (`backfillFrom`, `YYYY-MM-DD`; his pick of a range in setup is its approval, bounded by the monthly amount and his quota; `null` stops the backfill), or his preferences (`preferences`, only the keys he changed, `null` puts one back to its default: `askWithinDays` 3, `urgentWithinHours` 3, `ownPromiseWaitHours` 3,",
      "`calendarReminderMinutes` 30, `autoAddDaily` 3, `minInterruptImpact` `medium`, `wakeSettleSeconds` 60). Returns the settings as they now stand.",
    ].join(" "),
  ],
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
    'His token only. Change his directory (truth/: people, organizations, projects, areas, goals, what Life may keep): one entry, `add` or `edit`. An edit replaces that whole entry; it never deletes or reorders, and is refused, changing nothing, when his directory would not stay consistent. Fields per kind: `fetch("ask/change_directory_entry")`.',
    [
      "Change his directory (truth/: his people, organizations, projects, areas and goals, and what Life may keep), one change: `kind` person, organization, project, area, goal or may_keep; `action` add or edit. A person: `name`, `relation`, `aliases`, `handles` (added to the ones there), `language`, `pictureFrom` (whose picture shows: `contacts`, a source's name, or `none`). An organization: the same but `language`, and `domains` and `projects` (added), `people` (each `{id, role,",
      "until?}`: his word on that one, replacing their role; `until` a year or a day once they left). A project: `name`, `area` (an id), `status`, `repos` and `people` (added). An area: `name`. A goal: `text` with the project ids it serves in backticks, added last in his order, or `number` to replace one. may_keep: `text`, what Life may and may not keep, replacing it. `id` names the entry (a new one: from `name`). An edit replaces that whole entry (comments inside it are dropped;",
      "the data repo's git has the old one). It never deletes, reorders or changes more than that one entry, and is refused, changing nothing, when his directory would not stay consistent.",
    ].join(" "),
  ],
});

export const HIS_WORD_TOOLS = [
  CORRECT_MEMORY,
  DELETE_FROM_MEMORY,
  TELL_LIFE,
  CHANGE_SETTING,
  CHANGE_DIRECTORY_ENTRY,
].map(connectorWriteOf);
