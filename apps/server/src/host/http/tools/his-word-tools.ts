import { z } from "zod";
import { recordOwnerChange } from "../../../core/owner-changes";
import { changeSetting, SettingChange } from "../../../core/settings";
import { DeletionRequest } from "../../../memory/delete-from-memory";
import { isSourceOn } from "../../../memory/sources";
import { recordToldLife, TellLife } from "../../../memory/told-life";
import {
  PHONE_SETTINGS_LINE,
  PhoneSetting,
} from "../../../records/main-session-wire";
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
  says: 'His token only at the connector. Keep what the owner tells Life, only when he asked it to remember ("remember that…", an interview he asked for): `said`, his own words, verbatim, never a summary, and `asked`, the question he answered, if any. Life reads it with the rest of his day, at the night\'s run.',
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
    // Turning his receipts or typing on needs his Face ID, asked only on his phone.
    if (change.messaging && !caller.isHisPhone) {
      throw new Error("Not done: turn this on in Settings → Messaging.");
    }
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
    "His app's token only, on his word: `monthlyUsd` (what Life may spend), `aura` (the edge's look), `payWith` (the apps he pays with), `backfillFrom` (the day the backfill reads from; `null` stops it), `preferences` (his pacing; `null` resets a key) or `messaging` (his receipts and typing). Each: `fetch(\"ask/change_setting\")`.",
    [
      "The monthly amount Life may spend, in billed dollars (`monthlyUsd`; his subscriptions don't count; past it, background work slows; one piece of work stops and asks at 2% of it), or the edge's look as his halo settings save it (`aura`, every value whole), or the apps he pays with (`payWith`, the whole list, his current ones kept unless he changed them: each `{currency, app: {name, url}, payer?}`, `url` an https link into the app, `payer` a `project:` or `person:` ref of his directory when he pays as it, absent",
      "for himself; a payment card in that currency for that payer shows the app), or the local day the backfill reads his history from (`backfillFrom`, `YYYY-MM-DD`; his pick of a range in setup is its approval, bounded by the monthly amount and his quota; `null` stops the backfill), or his preferences (`preferences`, only the keys he changed, `null` puts one back to its default; say the new value and its default): `askWithinDays` (3: a step he owes asks him this many days before it is due), `urgentWithinHours`",
      "(3: a card's push breaks through this near its deadline; 0 never by deadline), `ownPromiseWaitHours` (3: an agent waits this long on his own promise; 0 at once), `calendarReminderMinutes` (30: the reminder on Life's appointments; 0 none), `autoAddDaily` (3: to-do items auto-added a day; 0 pauses), `minInterruptImpact` (`medium`: below it a matter stays quiet; `low`, `medium` or `high`), `wakeSettleSeconds` (60: new messages must be quiet this long before they wake an agent; 0 at once; for one person,",
      `matter or chat, his \`direct\` through \`record_instruction\`). Ask Life only: one setting of his phone (\`phone\`, \`{key, value}\`: ${PHONE_SETTINGS_LINE}), which his phone applies when the answer reaches it (Face ID before Send turns off only once he confirms with his Face ID there); never on words spoken to Life. His mode (\`prepare\`, \`tell\`, \`out\`) or how loud every push is (\`quiet\`, \`interrupt\`) is \`record_instruction\` with \`scope: "all"\` (Ask Life), never this.`,
      "His phone's app only: `messaging` (`{readReceipts, typing}`, each `{<source>: bool}`; off until he turns one on).",
      "The send guard, a send only as the exact draft he tapped and what leaves the Mac are never settings. Returns the Mac's settings as they now stand (`preferences` with defaults filled in), when it changed one, and with `phone`, what his phone does.",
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
      "Change his directory (truth/: his people, organizations, projects, areas and goals, and what Life may keep), one change: `kind` person, organization, project, area, goal or may_keep; `action` add or edit. A person: `name`, `relation`, `aliases`, `handles` (added to the ones there), `languages` (the languages they read, BCP 47 codes in order, replacing the list there: on his own entry `me`, what is never translated for him),",
      "`pictureFrom` (whose picture shows: `contacts`, a source's name, or `none`). An organization: the same but `languages`, and `domains` and `projects` (added), `people` (each `{id, role,",
      "until?}`: his word on that one, replacing their role; `until` a year or a day once they left). A project: `name`, `area` (an id), `status`, `repos` and `people` (added); pure context, it starts no agent. An area: `name`. A goal: `text` with the project ids it serves in backticks, added last in his order, or `number` to replace one. may_keep: `text`, what Life may and may not keep, replacing it. `id` names the entry (a new one: from `name`). An edit replaces that whole entry (comments inside it are",
      "dropped; the data repo's git has the old one). It never deletes, reorders or changes more than that one entry; checked on a copy first, it is refused, changing nothing, when his directory would not stay consistent. Returns what changed.",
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
