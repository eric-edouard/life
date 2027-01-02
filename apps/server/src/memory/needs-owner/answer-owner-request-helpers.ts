import { clock } from "../../core/clock";
import { oneAtATime } from "../../core/lock";
import { notDone } from "../../core/refused";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { PersonRef } from "../../records/fields";
import {
  answerNamingQueue,
  readNamingQueueNow,
  readOwnerVoiceId,
  readVoiceNames,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import type { ComputerHandoffSummary } from "../asks/computer-handoff";
import { OWNER } from "../identity/read-truth";
import { recordMatterControl } from "../matters/matter-controls";
import { readMatterById } from "../matters/matter-index-reads";
import type { OnStep } from "../owner-requests/draft-send-parts";
import { earliestFutureDeadlineMsOf } from "../owner-requests/later-time";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import {
  atOrganizationRefOf,
  readAtOrganizationPairs,
} from "../people/at-organization";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceIdOf,
  withVoiceGuesses,
} from "../people/voice-guesses";
import { dayStart, wall, zoneNow } from "../time/zone-store";

export interface OwnerAnswer {
  /** The `cardVersion` the client read (required on acting answers including `not-yet` and `edit`; omitted on `later`). */
  cardVersion?: string;
  /** Voice keys (`voiceKey(jobId, speakerLabel)`) taken out as a different voice on a mixed voice card. */
  excludeVoices?: string[];
  /** A new person's name: a voice's, or someone he adds to his directory (`namedIn`); an organization's, his name for it. */
  name?: string;
  /** His words, verbatim; on a your move's Start, the goal he saw. */
  note?: string;
  /** The option ids he picked: one for a guess of Life's; a request takes several, or none with `note`. */
  options: string[];
  /** True after his paired phone or Mac app checked his identity on a `verifiesOwner` option. */
  ownerVerified?: true;
  /** Who it is (`person:<id>`, or a name Life knows), for an option that names someone. */
  person?: string;
  /** His Later or Not yet return time (ISO, in the future, strictly before any known future deadline). */
  until?: string;
}

/** His answer's refusal when the ask he saw is gone (answered, or changed since it was shown), in words his app shows as they are. */
export const NO_LONGER_OPEN =
  "Not done: this ask is no longer open; it was answered or changed since it was shown, so nothing was saved.";

/** His Later, an answer every check takes (Later with no menu: his yes of 25 Nov 2026). */
export const LATER = "later";

/** A voice's queue item, as the voice server gives it now, and the people it was read with. */
export interface Voice {
  item: GuessedQueueItem;
  people: People;
}

/** `person`, checked: the options that name someone need it (`person:<id>`; a typed name is read first, `resolveTypedPerson`). */
export function personIn(a: OwnerAnswer) {
  const ref = PersonRef.safeParse(a.person);
  if (!ref.success) {
    throw notDone(
      "give who it is as `person` (person:<id>, or a name Life knows)."
    );
  }
  return ref.data;
}

/**
 * The voice the voice server still asks him to name for the open check `c`, as the voice server gives it now (never a kept list), and
 * only while it is the card he saw: one he can be asked about, suggesting the same person (its ref, `voiceConfirmationRefOf`).
 */
export async function readVoice(
  c: Pick<RequestForOwner, "ref">
): Promise<Voice> {
  const people = await readPeople();
  const queue = await withVoiceGuesses(
    await readNamingQueueNow(),
    undefined,
    undefined,
    undefined,
    people
  ).catch((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    throw notDone(
      `the voice guesses behind ${c.ref} cannot be read now (${message}).`
    );
  });
  const item = queue.find((i) => {
    if (i.kind === "several") {
      return false;
    }
    if (i.kind === "same_person") {
      const intoId = i.personId;
      const fromId =
        intoId !== null && intoId !== ""
          ? i.likely.find((id) => id !== intoId)
          : undefined;
      return (
        intoId !== null &&
        intoId !== "" &&
        fromId !== undefined &&
        `voice:same-person:${intoId}:${fromId}` === c.ref
      );
    }
    return voiceConfirmationRefOf(people, i) === c.ref;
  });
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
export const voiceTurn = oneAtATime();

/** His answer on a voice, sent to the voice server for the kept voices (omitting any `excludeVoices` taken out as a different voice); nothing is written in memory. */
export async function answerVoice(
  voice: Voice | undefined,
  answerOf: (
    v: Voice
  ) =>
    | Parameters<typeof answerNamingQueue>[1]
    | Promise<Parameters<typeof answerNamingQueue>[1]>,
  excludeVoices?: readonly string[]
) {
  if (!voice) {
    throw new Error(NO_LONGER_OPEN);
  }
  const allVoices = voice.item.voices.map(({ jobId, speakerLabel }) => ({
    jobId,
    speakerLabel,
  }));
  const excluded = new Set(excludeVoices);
  if (excluded.size > 0) {
    const knownKeys = new Set(
      allVoices.map((v) => voiceKey(v.jobId, v.speakerLabel))
    );
    const unknown = [...excluded].filter((k) => !knownKeys.has(k));
    if (unknown.length > 0) {
      throw notDone(
        `excludeVoices contains unknown voice key(s) for this card: ${unknown.join(", ")}.`
      );
    }
  }
  const kept =
    excluded.size > 0
      ? allVoices.filter(
          (v) => !excluded.has(voiceKey(v.jobId, v.speakerLabel))
        )
      : allVoices;
  // If every voice was excluded (or shared the same recording speaker label), split safely as `several` so no profile is poisoned.
  if (excluded.size > 0 && kept.length === 0) {
    return [
      await answerNamingQueue(allVoices, {
        kind: "several",
        people: [],
        unknown: false,
      }),
    ];
  }
  return [await answerNamingQueue(kept, await answerOf(voice))];
}

/** His answer to an acoustic `same_person` duplicate-profile voice card (`same_person` merge or `different_people` dismiss). */
export async function answerVoiceSamePerson(
  voice: Voice | undefined,
  kind: "different_people" | "same_person",
  pair: { fromPersonId: string; intoPersonId: string }
) {
  if (!voice) {
    throw new Error(NO_LONGER_OPEN);
  }
  return [
    await answerNamingQueue([], {
      fromPersonId: pair.fromPersonId,
      intoPersonId: pair.intoPersonId,
      kind,
    }),
  ];
}

const firstTokenOf = (value: string) =>
  value.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

/** Matches a typed voice name against the owner (full name, first name, or aliases) and directory people before creating a new voice person (#266). Returns null on ambiguity so no wrong person is assigned. */
function resolveTypedVoiceRef(people: People, rawName: string): string | null {
  const wanted = rawName.trim();
  if (!wanted) {
    return null;
  }
  const key = wanted.toLowerCase();
  const ownerEntry = people.truth.people.find(
    (p) => `person:${p.id}` === OWNER
  );
  const ownerNames = [
    ownerEntry?.name ?? people.nameOf(OWNER),
    ...(ownerEntry?.aliases ?? []),
  ].filter(Boolean);
  const ownerExact = ownerNames.some((n) => n.trim().toLowerCase() === key);
  const exactOthers = people.truth.people.filter(
    (p) =>
      `person:${p.id}` !== OWNER &&
      [p.name, ...p.aliases].some((n) => n.trim().toLowerCase() === key)
  );
  if (ownerExact && exactOthers.length === 0) {
    return OWNER;
  }
  if (!ownerExact && exactOthers.length === 1 && exactOthers[0]) {
    return `person:${exactOthers[0].id}`;
  }
  if (ownerExact || exactOthers.length > 1) {
    return null;
  }
  const resolved = people.resolve(wanted);
  if (resolved !== null && (resolved === OWNER || people.names.has(resolved))) {
    return resolved;
  }
  const ownerFirst = firstTokenOf(ownerEntry?.name ?? people.nameOf(OWNER));
  if (!ownerFirst || ownerFirst !== key) {
    return null;
  }
  const otherSharesFirst =
    people.truth.people.some(
      (p) =>
        `person:${p.id}` !== OWNER &&
        [p.name, ...p.aliases].some((n) => firstTokenOf(n) === ownerFirst)
    ) ||
    [...people.names.entries()].some(
      ([ref, displayName]) =>
        ref !== OWNER && firstTokenOf(displayName) === ownerFirst
    );
  return otherSharesFirst ? null : OWNER;
}

/**
 * Who a voice's answer names: a new person by `name` (matched against existing owner/directory names & aliases first),
 * him by the voice server's owner id, else the voice server id of Life's `person`
 * (`voiceIdOf`: the card's own, else the one id the voice server gives one of their names), else that person by their name.
 */
export async function thisIs(
  { item, people }: Voice,
  c: RequestForOwner,
  a: OwnerAnswer
) {
  let ref: string;
  if (a.name !== undefined && a.name !== "") {
    const matched = resolveTypedVoiceRef(people, a.name);
    if (matched === null) {
      return { kind: "confirm", name: a.name } as const;
    }
    ref = matched;
  } else {
    if (a.person === undefined || a.person === "") {
      throw notDone(`give person or name for ${c.ref}.`);
    }
    ref = personIn(a);
  }
  // Him: the voice server knows him by its owner's id only, never by his directory name (which would make a second him).
  if (ref === OWNER) {
    const own = await readOwnerVoiceId();
    if (own === undefined || own === "") {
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
  return id !== undefined && id !== ""
    ? ({ kind: "assign", personId: id } as const)
    : ({ kind: "confirm", name: people.nameOf(ref) } as const);
}

/** The first instant of next month where he is: a fix ask he kept is asked again then, if still due. */
export const monthEndOf = (now = clock()) => {
  const zone = zoneNow();
  const [y = 0, m = 0] = wall(now.toISOString(), zone)
    .day.split("-")
    .map(Number);
  const next =
    m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return dayStart(next, zone).toISOString();
};

/** Whether an answer option accepts a return time (`until`): `later` on any card, `not-yet` on `your move`, or `false` ("Not yet") on `ending`. */
const takesUntilOf = (
  options: readonly string[],
  group: RequestForOwnerGroup
) =>
  options.length === 1 &&
  (options[0] === LATER ||
    (group === "your move" && options[0] === "not-yet") ||
    (group === "ending" && options[0] === "false"));

/** Earliest future deadline for `check` at `now`: includes each open step's `due` on an `ending` card's matter so a matter-wide "Not yet" never outlasts an earlier step deadline. */
export function effectiveDeadlineOf(
  check: Pick<RequestForOwner, "deadline" | "group" | "matter" | "ref">,
  now: Date
): string | null {
  const candidates: (string | null | undefined)[] = [check.deadline];
  if (check.group === "ending") {
    const matterId =
      check.matter?.id ??
      (check.ref.startsWith("matter_") ? check.ref : undefined);
    const m = matterId === undefined ? undefined : readMatterById(matterId);
    if (m !== undefined && m !== null) {
      candidates.push(m.deadline);
      for (const step of m.steps) {
        if (step.ending === undefined) {
          candidates.push(step.due);
        }
      }
    }
  }
  const earliestMs = earliestFutureDeadlineMsOf(candidates, now.getTime());
  return earliestMs === undefined ? null : new Date(earliestMs).toISOString();
}

/** Refuses his own return time unless it is in the future, strictly before any known future deadline, and goes with `later` or `not-yet` alone. */
export const checkUntilOf = (
  { options, until }: OwnerAnswer,
  check: Pick<RequestForOwner, "deadline" | "group" | "matter" | "ref">
) => {
  if (until === undefined || until === "") {
    return;
  }
  if (!takesUntilOf(options, check.group)) {
    throw notDone("`until` goes with `later` or `not-yet` alone.");
  }
  const now = clock();
  const nowMs = now.getTime();
  const untilMs = Date.parse(until);
  if (untilMs <= nowMs) {
    throw notDone("`until` is not in the future.");
  }
  const deadline = effectiveDeadlineOf(check, now);
  if (deadline !== null && untilMs >= Date.parse(deadline)) {
    throw notDone("`until` must be before the deadline.");
  }
};

export function deferInLog(
  matterId: string | undefined,
  isDated: boolean,
  said: string | undefined,
  untilOf: (deferred: ReturnType<typeof recordMatterControl>) => string
) {
  const deferred =
    matterId !== undefined && matterId !== "" && !isDated
      ? recordMatterControl(matterId, { kind: "defer" }, { said })
      : undefined;
  const until = untilOf(deferred);
  const snoozed =
    matterId !== undefined && matterId !== "" && !deferred?.now
      ? recordMatterControl(matterId, { kind: "snooze", until }, { said })
      : undefined;
  return { until, written: deferred?.now ?? snoozed?.now };
}

/** Asks the agent service to start an agent on `c`'s matter with the goal he saw as its brief (host: `changeRegisteredAgent`); gives the ask's ledger line id. */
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

/** Ends by his word an ending card's closing matter and any open linked to-dos (`endByHisWord`); gives the lines written. */
export type EndEnding = () => Promise<unknown[]>;

/**
 * His "Check Messages again" (`run-check`) on the Messages automation fix ask (host: `checkMessagesAutomation`):
 * `messages-check` once the live test started, or Life's `done-seen` `not_found` (with `computerHandoff` and Life's
 * words) when Accessibility or Automation is off and the step was put in Life's menu bar on his computer.
 */
export type CheckMessagesAutomation = (ref?: string) => Promise<
  | { at: string; kind: "messages-check" }
  | {
      at: string;
      computerHandoff?: ComputerHandoffSummary;
      kind: "done-seen";
      line: string;
      state: "not_found";
    }
>;

/**
 * His "Show on my computer" on the Messages permission card leaves the card open until fixed. Never starts a
 * live Messages test; if live access is already complete on a stale Messages card, returns a ready notice instead.
 */
export type ShowMessagesAutomationOnComputer = (ref: string) => Promise<{
  at: string;
  computerHandoff?: ComputerHandoffSummary;
  kind: "done-seen";
  line: string;
  state: "not_found";
}>;

/** Changes his settings on his answer to a card (host: the settings gate's `changeSetting`, confirmed by the card). */
export type ChangeSettingByCard = (
  changes: { key: string; value: unknown }[],
  allowedBy: string
) => Promise<unknown>;

/** What a writer is given besides the check and his answer: a voice's queue item with the people it was read with, the steps to report, the agent service's start, a your move's end, the settings gate and the Messages automation check (his phone's own `answer_request_for_owner` only). */
export interface WriterExtras {
  addDirectoryEntry?: AddDirectoryEntry;
  addOrganizationPerson?: AddOrganizationPerson;
  changeSetting?: ChangeSettingByCard;
  checkMessagesAutomation?: CheckMessagesAutomation;
  endEnding?: EndEnding;
  endYourMove?: EndYourMove;
  onStep?: OnStep;
  showMessagesAutomationOnComputer?: ShowMessagesAutomationOnComputer;
  startAgent?: StartAgent;
  voice?: Voice;
}

export type Writer = (
  c: RequestForOwner,
  a: OwnerAnswer,
  x: WriterExtras
) => Promise<unknown[]>;

/**
 * A name his app typed as `person`, read as the one person it names, so his answer is never written against a guess: only
 * by his own word, his truth/ or his Contacts, and only a name no two of them share. Gives the answer with that person's
 * ref and their name, to show what was recorded; a `person:<id>`, or no person, passes as it is.
 */
export async function resolveTypedPerson(a: OwnerAnswer, read?: People) {
  if (
    typeof a.person !== "string" ||
    a.person === "" ||
    PersonRef.safeParse(a.person).success
  ) {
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

/**
 * The one party of `kind` his word, truth/ or Contacts already holds by `name`, else a new `kind` added to his directory
 * with what it is to him (`addDirectoryEntry`, his own token's answer only). A party of the other kind by that name is
 * refused, never reused nor doubled.
 */
export async function partyNamed(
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
  return await x.addDirectoryEntry(
    kind,
    name,
    typeof relation === "string" && relation !== "" ? { relation } : {}
  );
}

/** Who an answer that takes "person or name" names: its `person`, else his new person's `name` (`partyNamed`), his `note` as who they are. */
export const namedPartyIn = (a: OwnerAnswer, x: WriterExtras) =>
  typeof a.name === "string" && a.name !== ""
    ? partyNamed(a.name, "person", x, a.note)
    : personIn(a);

/** The pair an at organization card asks about, while Life still finds it as he saw it, its role too (its ref). */
export async function atOrganizationNow(c: Pick<RequestForOwner, "ref">) {
  const found = readAtOrganizationPairs(await readPeople()).find(
    (p) => atOrganizationRefOf(p) === c.ref
  );
  if (!found) {
    throw new Error(NO_LONGER_OPEN);
  }
  return found;
}

/** His answer to an ending check: written on its matter (`write`), the one kind of ending check left. */
export function endingOf<T>(
  ref: string,
  write: (id: string) => T | null | undefined
) {
  const done = ref.startsWith("matter_") ? write(ref) : null;
  if (done === null || done === undefined) {
    throw notDone(`no open ending question ${ref}.`);
  }
  return done;
}

/** Mark step done or Drop on a your move card: only through his own answer_request_for_owner, which gives `endYourMove`. */
export function endYourMoveOf(x: WriterExtras) {
  if (!x.endYourMove) {
    throw notDone(
      "Mark step done and Drop come only through his own answer_request_for_owner."
    );
  }
  return x.endYourMove();
}
