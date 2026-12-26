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
import { OWNER } from "../identity/read-truth";
import { recordMatterControl } from "../matters/matter-controls";
import { readMatterById } from "../matters/matter-index-reads";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceIdOf,
  withVoiceGuesses,
} from "../people/voice-guesses";
import { dayStart, wall, zoneNow } from "../time/zone-store";
import { earliestFutureDeadlineMsOf } from "./later-time";
import type { RequestForOwner } from "./requests-for-owner";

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
  /** His phone app only: true after Face ID, a fingerprint or the phone's lock passed on a `verifiesOwner` option. */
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
