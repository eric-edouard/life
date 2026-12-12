import { clock } from "../../core/clock";
import { oneAtATime } from "../../core/lock";
import { cardMoved, notDone } from "../../core/refused";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { readMonthlyUsd } from "../../core/settings";
import { PersonRef } from "../../records/fields";
import {
  answerNamingQueue,
  readNamingQueueNow,
  readOwnerVoiceId,
  readVoiceNames,
} from "../../sources/voice-server/voice-server-speakers";
import { recordCorrection } from "../corrections/record-corrections";
import { OWNER } from "../identity/read-truth";
import { isHomeLaterOf } from "../intake/arrival-home";
import { nextLookOfMatter } from "../matters/matter-attention";
import { recordMatterControl, reopenMatter } from "../matters/matter-controls";
import { matterOfSteps } from "../matters/matter-steps";
import { appendMatterEvent } from "../matters/matter-writer";
import { readMatterBook } from "../matters/matters";
import {
  atOrganizationRefOf,
  readAtOrganizationPairs,
} from "../people/at-organization";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { samePersonPairOf } from "../people/same-person";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceIdOf,
  withVoiceGuesses,
} from "../people/voice-guesses";
import { dayNow, dayStart, wall, zoneNow } from "../time/zone-store";
import type { EndByHisWord, LookForDone } from "./answer-submitted-request";
import { answerSubmittedRequest } from "./answer-submitted-request";
import {
  laterKeyOf,
  laterMatterOf,
  laterUntilOf,
  readCardLaters,
} from "./defer-owner-request";
import type { Freshen, OnStep } from "./draft-send-parts";
import {
  laterInstructionOf,
  laterOf,
  laterOnOf,
  laterTimeOf,
} from "./later-time";
import type { AddEventByHisWord, RunApifyByHisWord } from "./owner-request-add";
import { isLaterOptions, STALE_WORDS } from "./owner-request-version";
import type {
  LIFE_OWNER_REQUESTS,
  RequestForOwner,
} from "./requests-for-owner";

// His answer to a check (`answer_request_for_owner`, `bun life memory answer-decision`): one call for every kind. Each option goes to
// the writer its kind already has, and the line written names the check it settled (the decision's id, the fact
// check's ref, the person, card or name, the matter's steps). A new matter's Start and a decision's `ends` option are
// the answers that act through host: it hands them in (`startAgent`, `end`, `addDirectoryEntry`), since only host reaches the
// agent service, the to-do list and his directory.

export interface OwnerAnswer {
  /** The `cardVersion` the client read (required on acting answers and `edit`; omitted on `later` / `your move` `not-now`). */
  cardVersion?: string;
  /** A new person's name: a voice's, or someone he adds to his directory (`namedIn`); an organization's, his name for it. */
  name?: string;
  /** His words, verbatim; on a new matter's Start, the goal he saw. */
  note?: string;
  /** The option ids he picked: one for a guess of Life's; a decision takes several, or none with `note`. */
  options: string[];
  /** Who it is (`person:<id>`, or a name Life knows), for an option that names someone. */
  person?: string;
  /** His Later's own time (ISO, in the future): the check and its matter wait until then, never Life's pick. */
  until?: string;
}

/** Asks the agent service to start an agent on the new matter `c` with the goal he saw as its brief (host: `changeRegisteredAgent`); gives the ask's ledger line id. */
export type StartAgent = (
  c: RequestForOwner,
  goal: string
) => Promise<{ ask: string }>;

/** Adds a person or an organization to his directory by the name he gave answering a check, with what it is to him (host: `addDirectoryEntryByHisWord`); gives its ref. */
export type AddDirectoryEntry = (
  kind: "person" | "organization",
  name: string,
  fields?: { relation?: string }
) => Promise<string>;

/** Adds a person of his directory to an organization of it with a role, by his Yes on an at organization card (host: `addOrganizationPersonByHisWord`); gives what was done. */
export type AddOrganizationPerson = (
  organization: string,
  person: string,
  role: string
) => Promise<string>;

/** Ends by his word a your move card's step (its matter with it when the last open one), on its Mark step done or Drop (read by host before the plan: host's `closingOf` and `endByHisWord`); gives the lines written. */
export type EndYourMove = () => Promise<unknown[]>;

/**
 * His "At my Mac" on the Messages automation fix ask (host: `checkMessagesAutomation`, started, never awaited to its end):
 * the line it wrote, `messages-check` once the live test started, or Life's `done-seen` `not_found` (with its words) when
 * Accessibility is off and was asked on his Mac, which leaves the card open for his next tap, as an access card's look.
 */
export type CheckMessagesAutomation = () => Promise<
  | { at: string; kind: "messages-check" }
  | { at: string; kind: "done-seen"; line: string; state: "not_found" }
>;

/** Changes his settings on his answer to a card (host: the settings gate's `changeSetting`, confirmed by the card). */
export type ChangeSettingByCard = (
  changes: { key: string; value: unknown }[],
  allowedBy: string
) => Promise<unknown>;

/** What a writer is given besides the check and his answer: a voice's queue item with the people it was read with, the steps to report, the agent service's start, a your move's end, the settings gate and the Messages automation check (his phone's own `answer_request_for_owner` only). */
interface WriterExtras {
  addDirectoryEntry?: AddDirectoryEntry;
  addOrganizationPerson?: AddOrganizationPerson;
  changeSetting?: ChangeSettingByCard;
  checkMessagesAutomation?: CheckMessagesAutomation;
  endYourMove?: EndYourMove;
  onStep?: OnStep;
  startAgent?: StartAgent;
  voice?: Voice;
}

type Writer = (
  c: RequestForOwner,
  a: OwnerAnswer,
  x: WriterExtras
) => Promise<unknown[]>;

/** `person`, checked: the options that name someone need it (`person:<id>`; a typed name is read first, `typedPersonOf`). */
function personIn(a: OwnerAnswer) {
  const ref = PersonRef.safeParse(a.person);
  if (!ref.success) {
    throw notDone(
      "give who it is as `person` (person:<id>, or a name Life knows)."
    );
  }
  return ref.data;
}

/**
 * A name his app typed as `person`, read as the one person it names, so his answer is never written against a guess: only
 * by his own word, his truth/ or his Contacts, and only a name no two of them share. Gives the answer with that person's
 * ref and their name, to show what was recorded; a `person:<id>`, or no person, passes as it is.
 */
async function typedPersonOf(a: OwnerAnswer, read?: People) {
  if (!a.person || PersonRef.safeParse(a.person).success) {
    return { a, recordedAs: undefined };
  }
  const people = read ?? (await readPeople());
  const r = people.readingNow(a.person);
  if (!r || r.by === "guess" || (r.isShared && r.by !== "his word")) {
    throw notDone(
      `Life doesn't know who "${a.person}" is for sure; pick from the card or use their full name.`
    );
  }
  return { a: { ...a, person: r.ref }, recordedAs: people.nameOf(r.ref) };
}

/** Who an answer that takes "person or name" names: its `person`, else his new person's `name` (`partyNamed`), his `note` as who they are. */
const namedIn = (a: OwnerAnswer, x: WriterExtras) =>
  a.name ? partyNamed(a.name, "person", x, a.note) : personIn(a);

/**
 * The one party of `kind` his word, truth/ or Contacts already holds by `name`, else a new `kind` added to his directory
 * with what it is to him (`addDirectoryEntry`, his own token's answer only). A party of the other kind by that name is
 * refused, never reused nor doubled.
 */
async function partyNamed(
  name: string,
  kind: "person" | "organization",
  x: WriterExtras,
  relation?: string
) {
  const people = await readPeople();
  const r = people.readingNow(name);
  if (r && r.by !== "guess" && !r.isShared) {
    if (people.isOrganization(r.ref) !== (kind === "organization")) {
      throw notDone(
        `"${name}" is already ${kind === "organization" ? "a person" : "an organization"} he knows.`
      );
    }
    return r.ref;
  }
  if (!x.addDirectoryEntry) {
    throw notDone(
      `Life knows no one called "${name}"; add them to his directory first.`
    );
  }
  return x.addDirectoryEntry(kind, name, relation ? { relation } : {});
}

const correct = (said: object[], a: OwnerAnswer) =>
  Promise.all(
    said.map((s) =>
      recordCorrection({ ...s, ...(a.note ? { note: a.note } : {}) })
    )
  );

/** His "I don't care" on one of Life's own questions: that question (`ref`) is never asked again (`decision-dismissed`), as his words through Ask Life dismiss it. */
const dismissedOf = (c: Pick<RequestForOwner, "ref">, a: OwnerAnswer) =>
  correct([{ kind: "decision-dismissed", ref: c.ref }], a);

/** His answer's refusal when the ask he saw is gone (answered, or changed since it was shown), in words his app shows as they are. */
export const NO_LONGER_OPEN =
  "Not done: this ask is no longer open; it was answered or changed since it was shown, so nothing was saved.";

/** A voice's queue item, as the voice server gives it now, and the people it was read with. */
interface Voice {
  item: GuessedQueueItem;
  people: People;
}

/**
 * The voice the voice server still asks him to name for the open check `c`, as the voice server gives it now (never a kept list), and
 * only while it is the card he saw: one he can be asked about, suggesting the same person (its ref, `voiceConfirmationRefOf`).
 */
async function readVoice(c: Pick<RequestForOwner, "ref">): Promise<Voice> {
  const people = await readPeople();
  const queue = await withVoiceGuesses(
    await readNamingQueueNow(),
    undefined,
    undefined,
    undefined,
    people
  ).catch((e: Error) => {
    throw notDone(
      `the voice guesses behind ${c.ref} cannot be read now (${e.message}).`
    );
  });
  const item = queue.find(
    (i) => i.kind !== "several" && voiceConfirmationRefOf(people, i) === c.ref
  );
  if (!item) {
    throw new Error(NO_LONGER_OPEN);
  }
  return { item, people };
}

/**
 * One voice answer at a time in this process (the phone releases held answers at once): its read of the voice server's queue
 * and its answer share a turn. ponytail: a turn waits for the ones before it, each a queue read (34 to 120 ms measured)
 * and one write; a hung voice server holds the rest up to its read limit, past the phone's 15 s idle wait (the answer still
 * lands, the phone shows it failed). Answers from the CLI's own process are not in this chain.
 */
const voiceTurn = oneAtATime();

/** His answer on a voice, sent to the voice server for every turn of it; nothing is written in memory. */
async function answerVoice(
  voice: Voice | undefined,
  answerOf: (
    v: Voice
  ) =>
    | Parameters<typeof answerNamingQueue>[1]
    | Promise<Parameters<typeof answerNamingQueue>[1]>
) {
  if (!voice) {
    throw new Error(NO_LONGER_OPEN);
  }
  return [
    await answerNamingQueue(
      voice.item.voices.map(({ jobId, speakerLabel }) => ({
        jobId,
        speakerLabel,
      })),
      await answerOf(voice)
    ),
  ];
}

/**
 * Who a voice's answer names: a new person by `name`, him by the voice server's owner id, else the voice server id of Life's `person`
 * (`voiceIdOf`: the card's own, else the one id the voice server gives one of their names), else that person by their name.
 */
async function thisIs(
  { item, people }: Voice,
  c: RequestForOwner,
  a: OwnerAnswer
) {
  if (a.name) {
    return { kind: "confirm", name: a.name } as const;
  }
  if (!a.person) {
    throw notDone(`give person or name for ${c.ref}.`);
  }
  const ref = personIn(a);
  // Him: the voice server knows him by its owner's id only, never by his directory name (which would make a second him).
  if (ref === OWNER) {
    const own = await readOwnerVoiceId();
    if (!own) {
      throw notDone("Voice has not heard you yet.");
    }
    return { kind: "assign", personId: own } as const;
  }
  const aliases =
    people.truth.people.find((p) => `person:${p.id}` === ref)?.aliases ?? [];
  const id =
    voiceIdOf(people, item, ref) ??
    voiceIdOf(
      people,
      item,
      ref,
      await readVoiceNames([], [people.nameOf(ref), ...aliases])
    );
  return id
    ? ({ kind: "assign", personId: id } as const)
    : ({ kind: "confirm", name: people.nameOf(ref) } as const);
}

/** The new matter a check offers, as it reads now: its steps (what his word is pinned to) and its goal. */
async function newMatterOf(c: Pick<RequestForOwner, "ref">) {
  const v = matterOfSteps(await readMatterBook(await readPeople(), dayNow()), [
    c.ref,
  ]);
  if (!v?.goal) {
    throw notDone(`no matter ${c.ref} with a goal.`);
  }
  return { goal: v.goal, id: v.id, steps: v.steps.map((s) => s.ref) };
}

/** The pair an at organization card asks about, while Life still finds it as he saw it, its role too (its ref). */
async function atOrganizationNow(c: Pick<RequestForOwner, "ref">) {
  const found = readAtOrganizationPairs(await readPeople()).find(
    (p) => atOrganizationRefOf(p) === c.ref
  );
  if (!found) {
    throw new Error(NO_LONGER_OPEN);
  }
  return found;
}

/** His Later, an answer every check takes (Later with no menu: his yes of 25 Nov 2026); a your move card's `not-now` is it too. */
export const LATER = "later";

/** The first instant of next month where he is: a fix ask he kept is asked again then, if still due. */
const monthEndOf = (now = clock()) => {
  const zone = zoneNow();
  const [y = 0, m = 0] = wall(now.toISOString(), zone)
    .day.split("-")
    .map(Number);
  const next =
    m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return dayStart(next, zone).toISOString();
};

/**
 * His Later on check `c`: one `deferred` correction by its ref, plus its `Matter` if any held the same way. A
 * Later with a time of its own (his time of day, home, or the check's deadline) snoozes the matter until Life's time
 * (`laterOf`); one with none defers it (plan step 3, "Not now"): no lapse brings it back, only new evidence, and the
 * check waits for the matter's private recheck instead of tomorrow 9:00.
 */
/** Refuses his own Later time unless it is to come and goes with `later` or `not-now` alone. */
const checkUntilOf = ({ options, until }: OwnerAnswer) => {
  if (!until) {
    return;
  }
  if (
    options.length !== 1 ||
    !["later", "not-now"].includes(options[0] ?? "")
  ) {
    throw notDone("`until` goes with `later` or `not-now` alone.");
  }
  if (Date.parse(until) <= clock().getTime()) {
    throw notDone("`until` is not in the future.");
  }
};

const isMatterCardRef = (ref: string) =>
  ref.startsWith("move:") || ref.startsWith("matter_");

function deferInLog(
  matterId: string | undefined,
  isDated: boolean,
  said: string | undefined,
  untilOf: (deferred: ReturnType<typeof recordMatterControl>) => string
) {
  const deferred =
    matterId && !isDated
      ? recordMatterControl(matterId, { kind: "defer" }, { said })
      : undefined;
  const until = untilOf(deferred);
  const snoozed =
    matterId && !deferred?.now
      ? recordMatterControl(matterId, { kind: "snooze", until }, { said })
      : undefined;
  return { until, written: deferred?.now ?? snoozed?.now };
}

const deferOf = (c: RequestForOwner, a: OwnerAnswer) => {
  const on = laterOnOf(c);
  const instruction = laterInstructionOf(on);
  const isHome = Boolean(instruction && isHomeLaterOf(instruction));
  const isDated = Boolean(
    a.until || isHome || (instruction && laterTimeOf(instruction)) || c.deadline
  );
  const matterId = on.matter?.id;
  const { until, written } = deferInLog(
    matterId,
    isDated,
    a.note,
    (d) =>
      a.until ??
      (d?.now && nextLookOfMatter(d.now)) ??
      laterOf(on, clock(), instruction)
  );
  // A matter's own card (`move:<id>/…`, `matter_<id>`) keeps its Later in the matter log alone (unless waiting for home).
  if (written && isMatterCardRef(c.ref) && !(isHome && !a.until)) {
    return Promise.resolve([written]);
  }
  return correct(
    [
      {
        kind: "deferred",
        ref: c.ref,
        until,
        ...(isHome && !a.until ? { home: true } : {}),
        ...(matterId ? { matter: matterId } : {}),
      },
    ],
    a
  );
};

/**
 * His Undo of his Later on check `ref`: the hold lifted now, the matter it held (`laterMatterOf`) snoozed until now
 * (which its fold reads as lifted), and a lifting `deferred` line when a card Later holds it; none while nothing holds it.
 */
export async function liftLaterOf(ref: string) {
  if (!laterUntilOf(ref)) {
    return;
  }
  const at = clock().toISOString();
  const matterId = laterMatterOf(ref);
  const lifted = matterId
    ? recordMatterControl(matterId, { kind: "snooze", until: at })
    : undefined;
  if (readCardLaters().deferred.has(laterKeyOf(ref))) {
    return await correct([{ kind: "deferred", ref, until: at }], {
      options: [],
    });
  }
  return lifted?.now ? [lifted.now] : [];
}

/** His answer to an ending check: written on its matter (`write`), the one kind of ending check left. */
function endingOf<T>(ref: string, write: (id: string) => T | null | undefined) {
  const done = ref.startsWith("matter_") ? write(ref) : null;
  if (!done) {
    throw notDone(`no open ending question ${ref}.`);
  }
  return done;
}

/** Mark step done or Drop on a your move card: only through his own answer_request_for_owner, which gives `endYourMove`. */
function endYourMoveOf(x: WriterExtras) {
  if (!x.endYourMove) {
    throw notDone(
      "Mark step done and Drop come only through his own answer_request_for_owner."
    );
  }
  return x.endYourMove();
}

/** What each option of Life's guesses writes, by group; typed by `LIFE_OWNER_REQUESTS`, so every option has its writer. */
const WRITERS: {
  [G in keyof typeof LIFE_OWNER_REQUESTS]: Record<
    | (typeof LIFE_OWNER_REQUESTS)[G]["options"][number]["id"]
    // Still accepted from installed builds, no longer offered.
    | (G extends "voice" ? "not-anyone-i-know" : never),
    Writer
  >;
} = {
  // Bound to the pair he saw, while Life still finds it (`readAtOrganizationPairs`): Yes adds the link to his directory
  // (his own token's answer_request_for_owner only), No is his `not-at-organization`, so the pair is never asked again.
  "at organization": {
    "not-at-organization": async (c, a) => {
      const { organization, person } = await atOrganizationNow(c);
      return correct(
        [{ kind: "not-at-organization", organization, person }],
        a
      );
    },
    yes: async (c, _a, x) => {
      if (!x.addOrganizationPerson) {
        throw notDone(
          "Yes comes only through his own answer_request_for_owner."
        );
      }
      const { organization, person, role } = await atOrganizationNow(c);
      return [await x.addOrganizationPerson(organization, person, role)];
    },
  },
  "contacts card": {
    "same-person": async (c, a, x) =>
      correct(
        [{ from: c.ref, kind: "same-person", to: await namedIn(a, x) }],
        a
      ),
  },
  ending: {
    false: async (c) => [endingOf(c.ref, reopenMatter)],
    outdated: async (c) => [
      endingOf(
        c.ref,
        (id) => recordMatterControl(id, { kind: "handled" })?.now
      ),
    ],
  },
  // A fix ask: Raise doubles the monthly amount (`changeSetting`, his answer its confirm); Keep holds it until the month's end; Later, Life's
  // time; At my Mac checks Messages automation there (his tap is what runs its live test). Messaging sign-ins happen
  // on his Mac and clear the card automatically once the bridge reconnects, as this one does once the check passed.
  fix: {
    keep: (c, a) =>
      correct([{ kind: "deferred", ref: c.ref, until: monthEndOf() }], a),
    later: deferOf,
    mac: async (_c, _a, x) => {
      if (!x.checkMessagesAutomation) {
        throw notDone("only his own app checks his Mac.");
      }
      return [await x.checkMessagesAutomation()];
    },
    raise: async (c, _a, x) => {
      const monthly = readMonthlyUsd();
      if (monthly === undefined) {
        throw notDone("no monthly amount is set.");
      }
      if (!x.changeSetting) {
        throw notDone("his settings change only from his app.");
      }
      return [
        await x.changeSetting(
          [{ key: "budget.monthlyUsd", value: monthly * 2 }],
          `his answer "Raise" to "${c.question}"`
        ),
      ];
    },
  },
  "guessed person": {
    // His "I don't care": this guess is never asked again, and Life keeps it; another going by the same name still is.
    "not-relevant": dismissedOf,
    "same-person": async (c, a, x) =>
      correct(
        [{ from: c.ref, kind: "same-person", to: await namedIn(a, x) }],
        a
      ),
    // One name or handle is enough: his `this-is` to the guess is what confirms it (`guessTestOf`).
    "this-is": (c, a) =>
      correct(
        c.about
          .slice(0, 1)
          .map((n) => ({ kind: "this-is", nameOrHandle: n, person: c.ref })),
        a
      ),
  },
  name: {
    "not-relevant": dismissedOf,
    // His name for it (default the card's first name) and his words as what it is to him; each name of the card is it.
    organization: async (c, a, x) => {
      const party = await partyNamed(
        a.name ?? c.about[0] ?? "",
        "organization",
        x,
        a.note
      );
      return correct(
        c.about.map((n) => ({
          kind: "this-is",
          nameOrHandle: n,
          person: party,
        })),
        a
      );
    },
    "this-is": async (c, a, x) => {
      const person = await namedIn(a, x);
      return correct(
        c.about.map((n) => ({ kind: "this-is", nameOrHandle: n, person })),
        a
      );
    },
  },
  "new matter": {
    dismiss: async (c, a) => {
      const { id } = await newMatterOf(c);
      const words = a.note?.trim();
      const done = appendMatterEvent({
        action: "dismissed",
        at: clock().toISOString(),
        by: "owner",
        kind: "control",
        matterId: id,
        ...(words && words.length <= 2000 ? { said: words } : {}),
      });
      return "event" in done ? [done.event] : [];
    },
    // His words (from `note`, else the goal as it reads now) reach the agent verbatim as `said`, never saved as the matter's goal.
    start: async (c, a, x) => {
      if (!x.startAgent) {
        throw notDone(
          "Start comes only through his own answer_request_for_owner."
        );
      }
      return [
        await x.startAgent(c, a.note ?? (await newMatterOf(c)).goal.text),
      ];
    },
  },
  // Bound to the pair he saw (`samePersonRefOf`): "Same person" folds the guess into the other; "Different"
  // says each of the guess's handles is not them, so the pair is never asked again.
  "same person": {
    "not-this-person": (c, a) =>
      correct(
        c.about.map((n) => ({
          kind: "not-this-person",
          nameOrHandle: n,
          person: samePersonPairOf(c.ref).other,
        })),
        a
      ),
    "same-person": (c, a) => {
      const { guess, other } = samePersonPairOf(c.ref);
      return correct([{ from: guess, kind: "same-person", to: other }], a);
    },
  },
  voice: {
    // "Yes" to the guess in use: the person the voice server suggests (the check's `subject`).
    "is-them": (c, a, { voice }) => {
      if (a.name || (a.person && a.person !== c.subject)) {
        throw notDone(
          `"Yes" names the person on ${c.ref}; another person or a name goes with "Someone else…".`
        );
      }
      return answerVoice(voice, (i) =>
        thisIs(i, c, { ...a, person: c.subject ?? undefined })
      );
    },
    media: (_c, _a, { voice }) =>
      answerVoice(voice, async () => ({ kind: "media" })),
    "not-anyone-i-know": (_c, _a, { voice }) =>
      answerVoice(voice, async () => ({ kind: "stranger" })),
    "not-relevant": (_c, _a, { voice }) =>
      answerVoice(voice, async () => ({ kind: "not_relevant" })),
    "this-is": (c, a, { voice }) => answerVoice(voice, (v) => thisIs(v, c, a)),
  },
  // Done, Drop and Hand over act through host (`endYourMove`, `startAgent`), only as the card offers them now.
  "your move": {
    done: (_c, _a, x) => endYourMoveOf(x),
    drop: (_c, _a, x) => endYourMoveOf(x),
    "not-now": deferOf,
    start: async (c, a, x) => {
      if (!(x.startAgent && c.options.some((o) => o.id === "start"))) {
        throw notDone(
          "Hand over comes only through his own answer_request_for_owner, while the decision offers it."
        );
      }
      return [await x.startAgent(c, a.note ?? c.goal ?? c.title)];
    },
  },
};

/**
 * Records his answer to the open check `check` (host finds it: `readOpenRequestForOwner`) through its kind's writer (a decision's
 * draft is sent only `via` his app); returns the check, the lines written and, for a voice, its queue item. `onStep`
 * hears `recorded` once they are, and a send's or a start's own steps; `answerKey` is his app's key for this tap, kept on a
 * decision's answer; `startAgent` (a new matter's Start), `end` (a decision's `ends` option), `look` (its `looks` option) and `addDirectoryEntry` (a new
 * person or organization he names, `partyNamed`), `addOrganizationPerson` (an at organization card's Yes) and `checkMessagesAutomation` (the Messages automation fix ask's At my Mac, his phone's alone) are given only for his own token's `answer_request_for_owner`. Throws when the
 * option is not one of its own.
 */
export async function answerRequestForOwner(
  check: RequestForOwner,
  a: OwnerAnswer,
  via: "connector" | "session",
  {
    addDirectoryEntry,
    addOrganizationPerson,
    add,
    answerKey,
    changeSetting,
    checkMessagesAutomation,
    end,
    endYourMove,
    freshen,
    look,
    onStep,
    run,
    startAgent,
  }: Omit<WriterExtras, "voice"> & {
    add?: AddEventByHisWord;
    answerKey?: string;
    end?: EndByHisWord;
    freshen?: Freshen;
    look?: LookForDone;
    run?: RunApifyByHisWord;
  } = {}
) {
  const { ref } = check;
  checkUntilOf(a);
  if (a.options.length === 1 && a.options[0] === LATER) {
    const done = await deferOf(check, a);
    onStep?.("recorded");
    return {
      answer: a,
      check,
      done,
      item: undefined,
      recordedAs: undefined,
      ref,
    };
  }
  const isActing = !isLaterOptions(a.options, check.group);
  if (check.group === "agent question") {
    return {
      answer: a,
      check,
      // The entry checks the version his answer names against the card as shown (`card_moved`), before any write.
      done: await answerSubmittedRequest(ref, a.options, a.note, {
        add,
        answerKey,
        end,
        freshen,
        look,
        onStep,
        run,
        ...(isActing
          ? { version: { named: a.cardVersion, shown: check.cardVersion } }
          : {}),
        via,
      }),
      item: undefined,
      recordedAs: undefined,
      ref,
    };
  }
  if (isActing && a.cardVersion !== check.cardVersion) {
    throw cardMoved(STALE_WORDS);
  }
  const writers: Partial<Record<string, Writer>> =
    WRITERS[check.group as Exclude<RequestForOwnerGroup, "agent question">];
  const [option = "", ...more] = a.options;
  const write = Object.hasOwn(writers, option) ? writers[option] : undefined;
  if (!write || more.length > 0) {
    throw notDone(`pick one of ${Object.keys(writers).join(", ")} for ${ref}.`);
  }
  const answer = async (read?: Voice) => {
    const typed = await typedPersonOf(a, read?.people);
    const done = await write(check, typed.a, {
      addDirectoryEntry,
      addOrganizationPerson,
      changeSetting,
      checkMessagesAutomation,
      endYourMove,
      onStep,
      startAgent,
      voice: read,
    });
    return { done, typed, voice: read };
  };
  // A voice is read and answered in its turn: each reads the voice server's queue after the answer before it landed.
  const { done, typed, voice } = await (check.group === "voice"
    ? voiceTurn(async () => answer(await readVoice(check)))
    : answer());
  if (done.length === 0) {
    throw notDone(`${ref} names no one to correct.`);
  }
  onStep?.("recorded");
  return {
    answer: typed.a,
    check,
    done,
    item: voice?.item,
    recordedAs: typed.recordedAs ?? a.name,
    ref,
  };
}
