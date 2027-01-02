import { iso } from "../../core/clock";
import { newestWithin } from "../../core/lists";
import { VOICE_NAMING_READ } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import type {
  NamingQueueItem,
  VoiceRow,
} from "../../voice-server/voice-server-speakers";
import {
  ownAnswerOf,
  readSpeakerVoices,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import { openStore } from "../../voice-server/voice-store";
import { parseTurnRef } from "../../voice-server/voice-turns";
import { nameKey } from "../identity/unit-names";
import type { Step } from "../runs/run";
import { begin, chunks, readsOf } from "../runs/run";
import { READ_REPLIES } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { turnRefOf, unnamedTurnKey, voiceTokensOf } from "../units/voice-units";
import type { ConversationSummaryWork } from "./conversation-summaries";
import { withOf } from "./exchange-reads";
import type { Brief } from "./naming-context";
import {
  CALL_SLACK,
  calendarGuestsOf,
  excerptPartOf,
  expectedCompanyOf,
  HEARD_WITHIN,
  isHeardAround,
  isPlannedBefore,
  messagesAroundOf,
  namingBriefOf,
  otherEvidenceOf,
  overlappingPhoneCallsOf,
  possibleSpeakersOf,
  topSoundMatchesOf,
  voiceGroupsOf,
} from "./naming-context";
import type { NamingContext } from "./naming-day";
import { readNamingBasis, readNamingContext } from "./naming-day";
import type { NamingInput } from "./naming-evidence";
import {
  checkedVoices,
  evidenceOf,
  mediaAppsDuringOf,
} from "./naming-evidence";
import { stayOf } from "./places";
import type { People } from "./read-people";
import { hasReplyFor, READS, readReplyIndex } from "./read-replies";
import type { SpokenPart } from "./spoken-conversations";
import { isSummarised, partLine } from "./spoken-conversations";
import type { Asked } from "./store-reply";
import { makeReplies } from "./store-reply";
import { voicePersonOf } from "./who";

// The voice naming (docs/glossary.md): one read of each part of a conversation recorded in person (a long one, or a
// short one near a call or a plan: `isWorthNaming`), saying for each voice group no one named the person it probably is,
// from the lines and the day around them, how sure the model's own word (`namingConfidenceOf`). A guess stays a guess: it is
// stored by `memory/people/read-replies.ts` after `checkedVoices` (never as the model gave it) and acts on nothing: no person is
// created or folded, nothing goes to the voice server, no line any step reads changes. What is pending is derived from the
// stored lines (`hasReplyFor`) and the keys of the part now (`unnamedTurnKey`); the night asks, behind his `voiceNaming`
// setting, which gates the calls and never the reading of what is stored.

/** The most calls a night makes: a first build takes several nights, the newest first. */
export const VOICE_NAMING_CALLS = 40;
/** Of those, the most kept for the voice cards Life has no name for (`readVoiceCardParts`), asked last so theirs is the newest guess. */
export const VOICE_CARD_CALLS = 20;

/** A queue item's evidence as his card shows it (the requests’ `shownClipsOf`), given by the step's caller. */
export type ShownClipsOf = (item: NamingQueueItem) => {
  evidence: NamingQueueItem["evidence"];
};
/** Builds one queue-scoped `ShownClipsOf` reader so deletion lookups run at most once per queue while still honoring mid-run deletions. */
export type ShownClipsForQueueOf = () => ShownClipsOf;
/** The one-to-one messages of the possible speakers a call shows, over the expected company's window: this many characters. */
const MESSAGES_CHARS = 4000;
const { prompt: PROMPT } = READS.voice_naming;

/** The recording a turn key is of. */
export const recordingJobOf = (key: string) =>
  parseTurnRef(turnRefOf(key))?.jobId ?? "";

/**
 * A person's brief for a part of the conversation running from `began` to `ended`: how he has met them within 90 days of
 * this day (in person: the turns that make them possible, `isHeardAround`; by call: the 90 days before), who is often
 * there too, and what his directory holds.
 */
function briefOf(
  ref: string,
  part: SpokenPart,
  [began, ended]: [string, string],
  c: NamingContext,
  calendar?: string
) {
  if (!ref.startsWith("person:")) {
    return calendar ?? "";
  }
  const from = localDate(
    new Date(Date.parse(part.at) - HEARD_WITHIN).toISOString()
  );
  const recent = (list: string[] = []) =>
    list.filter((d) => d >= from && d < part.day);
  const inPerson = [
    ...new Set(
      c.met
        .filter(
          (h) => h.ref === ref && isHeardAround(h.at, part.at, began, ended)
        )
        .map((h) => localDate(h.at))
    ),
  ].sort();
  const withThem = new Map<string, number>();
  for (const day of inPerson) {
    for (const other of c.onDay.get(day) ?? []) {
      if (other !== ref) {
        withThem.set(other, (withThem.get(other) ?? 0) + 1);
      }
    }
  }
  const person = c.people.truth.people.find((p) => `person:${p.id}` === ref);
  const brief: Brief = {
    byCall: recent(c.callDays.get(ref)),
    calendar,
    details: c.detailsFor(ref),
    inPerson,
    languages: person?.languages,
    plan: c.scheduled.get(part.day)?.get(ref),
    often: [...withThem]
      .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 2)
      .map(([other]) => c.people.nameOf(other)),
    relation: withOf(ref.slice("person:".length), c.people).relation,
  };
  return namingBriefOf(brief);
}

/** The phone calls near [from, to), with `CALL_SLACK` either side (the phone's clock and the pendant's differ). */
const callsNear = (
  c: Pick<NamingContext, "events" | "people">,
  from: string,
  to: string
) =>
  overlappingPhoneCallsOf(
    c.events,
    iso(Date.parse(from) - CALL_SLACK),
    iso(Date.parse(to) + CALL_SLACK),
    c.people
  );

/** Whether a part holds a voice belonging to an active naming-queue card. */
const isQueuedPart = (part: SpokenPart, queue?: NamingContext["queue"]) =>
  Boolean(
    queue &&
    part.voices.some((v, n) =>
      queue.has(voiceKey(recordingJobOf(part.keys[n] ?? ""), v.label))
    )
  );

/** Worth a naming read: queued card, long (`isSummarised`), near a call (`callsNear`), or message in `PLANNED_WITHIN`. */
export function isWorthNaming(
  parts: SpokenPart[],
  c: Pick<NamingContext, "company" | "events" | "people" | "queue">
) {
  const [began, ended] = [parts[0]?.at ?? "", parts.at(-1)?.until ?? ""];
  return (
    parts.some((p) => isQueuedPart(p, c.queue)) ||
    isSummarised(parts) ||
    callsNear(c, began, ended).lines.length > 0 ||
    [...c.company.values()].some((list) =>
      isPlannedBefore(list, Date.parse(began))
    )
  );
}

/**
 * A part as the naming read asks it, or null when no voice is left unnamed. `began` and `ended` bound its conversation,
 * `voices` what the voice server says of the voices of its recordings. Who could be there (`possibleSpeakersOf`, with his expected
 * company over the conversation, `expectedCompanyOf`) decides which names to trust: a voice the voice server named by sound as
 * someone who could not be there (`basis: recognized`) is shown as a `V` like an unnamed one, and may be guessed again.
 * A `V` is a voice group (`voiceGroupsOf`, Voice's naming queue items); its guess is stored under the keys of its
 * recording voices (`unnamedTurnKey` for those, the turn's own key for the rest). `hidden` (the score's hidden run,
 * never the night) is voices (`voiceKey`) shown as unnamed whatever the voice server says of them, and whose answers
 * name no one as possible; a part with none of them is null.
 */
export function namingOf(
  part: SpokenPart,
  [began, ended]: [string, string],
  voices: VoiceRow[],
  c: NamingContext,
  { hidden, shownClipsOf }: { hidden?: Set<string>; shownClipsOf: ShownClipsOf }
) {
  const jobAt = (n: number) => recordingJobOf(part.keys[n] ?? "");
  const rows = new Map(
    voices.map((v) => [voiceKey(v.jobId, v.speakerLabel), v])
  );
  const calls = callsNear(c, part.at, part.until);
  const expected = expectedCompanyOf(c.company, began, ended);
  const chats = new Map(expected.map((e) => [e.ref, e.chats]));
  const calendar = calendarGuestsOf(c.calendar, part.at, part.until, c.people);
  const refOf = (id: string) =>
    voicePersonOf(c.people.resolve, id, c.names.get(id));
  const baseSigns = {
    answered: voices.flatMap((v) => {
      const own = ownAnswerOf(v);
      return own?.kind === "person" &&
        hidden?.has(voiceKey(v.jobId, v.speakerLabel)) !== true
        ? (refOf(own.personId) ?? [])
        : [];
    }),
    calendar: [...calendar.keys()],
    expected: expected.map((e) => e.ref),
    facts: [...(c.facts.get(part.day) ?? [])],
    heard: c.heard,
    onCall: calls.people,
    pictured: [...(c.pictured.get(part.day) ?? [])],
    scheduled: [...(c.scheduled.get(part.day)?.keys() ?? [])],
  };
  const speakersOf = (signs: Parameters<typeof possibleSpeakersOf>[0]) => {
    const canon = (list: string[]) => list.map((r) => c.people.canon(r));
    const offered = possibleSpeakersOf(
      {
        ...signs,
        answered: canon(signs.answered),
        calendar: canon(signs.calendar),
        expected: canon(signs.expected),
        facts: canon(signs.facts),
        heard: signs.heard.map((h) => ({ ...h, ref: c.people.canon(h.ref) })),
        likely: signs.likely ? canon(signs.likely) : undefined,
        onCall: canon(signs.onCall),
        pictured: canon(signs.pictured),
        scheduled: canon(signs.scheduled),
      },
      part.at,
      began,
      ended,
      c.people.isOrganization
    );
    const wholeNameKey = (ref: string) => {
      const name = c.people.nameOf(ref).trim();
      return name.split(/\s+/).length > 1 ? nameKey(name) : "";
    };
    const nonGuessWholeNames = new Set(
      offered
        .filter((ref) => !c.people.isGuess(ref))
        .map(wholeNameKey)
        .filter(Boolean)
    );
    const seenGuessWholeNames = new Set<string>();
    return offered.filter((ref) => {
      if (!c.people.isGuess(ref)) {
        return true;
      }
      const key = wholeNameKey(ref);
      if (!key) {
        return true;
      }
      if (nonGuessWholeNames.has(key) || seenGuessWholeNames.has(key)) {
        return false;
      }
      seenGuessWholeNames.add(key);
      return true;
    });
  };
  const lifeCould = new Set(speakersOf(baseSigns));
  const unnamed = part.voices.map((v, n) => {
    const key = voiceKey(jobAt(n), v.label);
    if (hidden?.has(key) === true) {
      return true;
    }
    if (v.owner) {
      return false;
    }
    if (typeof v.name !== "string" || v.name === "") {
      return true;
    }
    const ref = voicePersonOf(c.people.resolve, v.from, v.name);
    return (
      rows.get(key)?.basis === "recognized" &&
      !(typeof ref === "string" && ref !== "" && lifeCould.has(ref))
    );
  });
  const likely = topSoundMatchesOf(
    part.voices.flatMap((v, n) =>
      unnamed[n] === true
        ? [rows.get(voiceKey(jobAt(n), v.label))?.likeness ?? []]
        : []
    ),
    refOf,
    c.people.isOrganization
  );
  const possible = speakersOf({ ...baseSigns, likely });
  const could = new Set(possible);
  const keys = part.keys.map((k, n) =>
    unnamed[n] === true
      ? unnamedTurnKey(turnRefOf(k), part.voices[n]?.label ?? "")
      : k
  );
  // The `V` each recording voice is stored as, the one numbering `voiceGuessesOf` reads back.
  const stored = voiceTokensOf(keys.filter((_, n) => unnamed[n] === true));
  // The hidden run asks only the parts holding a voice it hid.
  if (
    stored.size === 0 ||
    (hidden && ![...stored.keys()].some((v) => hidden.has(v)))
  ) {
    return null;
  }
  const groups = voiceGroupsOf(
    part.voices.map((v, n) =>
      unnamed[n] === true ? voiceKey(jobAt(n), v.label) : null
    ),
    (v) => c.queue.get(v)?.id
  );
  const likenessOf = (recorded: string[]) => {
    const best = new Map<string, number>();
    for (const l of recorded.flatMap((v) => rows.get(v)?.likeness ?? [])) {
      const person = voicePersonOf(
        c.people.resolve,
        l.personId,
        c.names.get(l.personId)
      );
      if (typeof person === "string" && person !== "" && could.has(person)) {
        best.set(person, Math.max(best.get(person) ?? 0, l.score));
      }
    }
    return [...best].map(([person, score]) => ({
      person,
      score: Math.round(score * 100) / 100,
    }));
  };
  const place = stayOf(part.at, part.until, c.stays)?.place ?? undefined;
  const mediaApps = mediaAppsDuringOf(c.screen, part.at, part.until);
  const fullLines = part.voices.map((v, n) =>
    partLine(n, v, groups.lineTokens[n] ?? v.name ?? "me")
  );
  const callLines = new Set(
    part.voices.flatMap((v, n) =>
      v.text.startsWith("(over the phone)") ? [n] : []
    )
  );
  const candidateNames = [
    ...possible.map((ref) => c.people.nameOf(ref)),
    ...[...chats.values()].flat(),
  ];
  const input: NamingInput = {
    calls: calls.lines,
    day: part.day,
    lines: excerptPartOf(fullLines, unnamed, candidateNames, callLines),
    ...(mediaApps.length > 0 ? { mediaApps } : {}),
    messages: messagesAroundOf(
      possible,
      [part.at, part.until],
      [began, ended],
      c.company,
      c.people,
      MESSAGES_CHARS
    ),
    people: possible.map((ref) => ({
      brief: briefOf(ref, part, [began, ended], c, calendar.get(ref)),
      ...((chats.get(ref)?.length ?? 0) > 0 ? { chats: chats.get(ref) } : {}),
      name: c.people.nameOf(ref),
      ref,
    })),
    ...(typeof place === "string" && place !== "" ? { place } : {}),
    voices: [...groups.members].map(([token, recorded]) => {
      const item = c.queue.get([...recorded.keys()][0] ?? "");
      const evidence = item
        ? otherEvidenceOf(
            item.conversations,
            item.voices,
            shownClipsOf(item).evidence,
            new Set(part.keys.map((k) => recordingJobOf(k)))
          )
        : [];
      const itemName = item?.name;
      return {
        ...(evidence.length > 0 ? { evidence } : {}),
        ...(typeof itemName === "string" && itemName !== ""
          ? { heard: itemName }
          : {}),
        likeness: likenessOf([...recorded.keys()]),
        voice: token,
      };
    }),
  };
  // A voice he answered "A stranger", not relevant or otherwise as no one is never guessed (the hidden run's own are).
  const noOne = new Set(
    part.voices.flatMap((v, n) => {
      const key = voiceKey(jobAt(n), v.label);
      const own =
        unnamed[n] === true && hidden?.has(key) !== true
          ? ownAnswerOf(rows.get(key))
          : undefined;
      return own !== undefined && own !== null && own.kind !== "person"
        ? [groups.lineTokens[n] ?? ""]
        : [];
    })
  );
  const members = new Map(
    [...groups.members].map(([token, recorded]) => [
      token,
      new Map([...recorded].map(([v, lines]) => [stored.get(v) ?? "", lines])),
    ])
  );
  const { evidence, mixed, strongSound } = evidenceOf(part, groups, {
    calendar,
    chats,
    company: c.company,
    detailsFor: c.detailsFor,
    names: c.names,
    onCall: calls.people,
    people: c.people,
    place,
    possible,
    queue: c.queue,
    rows,
    scheduled: c.scheduled,
  });
  return {
    groups,
    input,
    keys,
    known: { evidence, members, mixed, noOne, strongSound },
  };
}

/** How the score's hidden run shows a conversation: the voices (`voiceKey`) shown as unnamed, and what is left said of them all. */
export type Hiding = (rows: VoiceRow[]) => {
  hidden: Set<string>;
  rows: VoiceRow[];
};

/** The voices (`voiceKey`) he answered whole, a person, not relevant or "A stranger", and not mixed: what the score's hidden run hides. */
export const hideAnswered: Hiding = (rows) => ({
  hidden: new Set(
    rows.flatMap((v) => {
      const kind = ownAnswerOf(v)?.kind;
      return !v.mixed &&
        (kind === "person" || kind === "not_relevant" || kind === "unknown")
        ? [voiceKey(v.jobId, v.speakerLabel)]
        : [];
    })
  ),
  rows,
});

/** What a run would do: the parts with a voice to name, and the calls due (those with no stored reply under their keys now). */
export type VoiceNamingWork = Awaited<ReturnType<typeof readVoiceNamingWork>>;

/** One read of the voice server's voices for the whole of a conversation (not for each part), those of its own recordings. */
async function readConversationVoices(parts: SpokenPart[]) {
  const jobs = new Set(
    parts.flatMap((p) => p.keys.map((k) => recordingJobOf(k)))
  );
  const rows = await readSpeakerVoices(
    new Date(parts[0]?.at ?? ""),
    new Date(Date.parse(parts.at(-1)?.until ?? "") + 1)
  );
  return rows.filter((v) => jobs.has(v.jobId));
}

/**
 * Whether a part's naming is already stored under its turns' keys as they stand (a voice nobody named kept as
 * `unnamedTurnKey`, any other as its own key), decided with no read of the voice server. A part with a voice the voice server named by
 * sound is not recognised here (rule 3 may have hidden it): it is read again until the night stops examining it.
 */
function isStored(part: SpokenPart, index: ReturnType<typeof readReplyIndex>) {
  const keys = part.keys.map((k, n) =>
    (part.voices[n]?.name ?? "") !== "" || part.voices[n]?.owner === true
      ? k
      : unnamedTurnKey(turnRefOf(k), part.voices[n]?.label ?? "")
  );
  return hasReplyFor(keys, VOICE_NAMING_READ, index);
}

type NamingAsked = Asked<NamingInput> & { queued?: boolean };

/** The parts of one conversation with a voice to name, and the calls due among them (those with no stored reply under their keys now). */
function namingsOf(
  parts: SpokenPart[],
  due: SpokenPart[],
  voices: VoiceRow[],
  c: NamingContext,
  index: ReturnType<typeof readReplyIndex>,
  {
    again,
    hiding,
    readAt,
    shownClipsOf,
  }: {
    again?: boolean;
    hiding?: Hiding;
    readAt: Date;
    shownClipsOf: ShownClipsOf;
  }
) {
  const { hidden, rows } = hiding?.(voices) ?? { rows: voices };
  const namings = due.flatMap((part) => {
    const n = namingOf(
      part,
      [parts[0]?.at ?? part.at, parts.at(-1)?.until ?? part.until],
      rows,
      c,
      { hidden, shownClipsOf }
    );
    return n ? [{ n, part }] : [];
  });
  const asked: NamingAsked[] = namings
    .filter(
      ({ n }) =>
        again === true || !hasReplyFor(n.keys, VOICE_NAMING_READ, index)
    )
    .map(({ n, part }) => ({
      at: part.at,
      call: {
        checked: (reply) => checkedVoices(reply, n.input, n.known),
        firstAt: part.at,
        input: n.input,
        keys: n.keys,
        readAt,
        reads: readsOf(part.units.map((unit) => ({ source: "voice", unit }))),
        starts: [0],
      },
      queued: isQueuedPart(part, c.queue),
      read: VOICE_NAMING_READ,
    }));
  return { asked, named: namings.length };
}

/**
 * The calls due for the parts of the conversations the summaries examine (`readConversationSummaryWork`) that are worth a
 * naming read (`isWorthNaming`): one read of the voice server's voices per conversation. With `again` a part is due
 * even when a reply is stored. With `hiding` (the score's hidden run) the voices it names are shown as unnamed.
 */
export async function readVoiceNamingWork(
  found: Pick<ConversationSummaryWork, "parts" | "readAt">,
  people: People,
  {
    again,
    chats,
    hiding,
    shownClipsForQueue,
    shownClipsOf,
  }: {
    again?: boolean;
    chats?: SourceEvent[];
    hiding?: Hiding;
    shownClipsForQueue?: ShownClipsForQueueOf;
    shownClipsOf: ShownClipsOf;
  },
  where = READ_REPLIES,
  open = openStore
) {
  const asked: NamingAsked[] = [];
  let named = 0;
  const index = readReplyIndex(where);
  // Due only if a voice could be named and nothing is stored for the part: decided before any read of the voice server.
  const talks = found.parts
    .map((parts) => ({
      due: parts.filter(
        (part) =>
          part.voices.some((v) => !v.owner) &&
          (again === true || !isStored(part, index))
      ),
      parts,
    }))
    .filter((t) => t.due.length > 0);
  const basis =
    talks.length > 0
      ? await readNamingBasis(
          talks.flatMap((t) => t.due),
          people,
          new Set(
            talks.flatMap((t) =>
              t.parts.flatMap((p) => p.keys.map(recordingJobOf))
            )
          ),
          chats
        )
      : undefined;
  // The day reads (observations, calendar, stays, screen) wait until a conversation is worth naming.
  const worth = basis ? talks.filter((t) => isWorthNaming(t.parts, basis)) : [];
  const c =
    basis && worth.length > 0
      ? await readNamingContext(
          basis,
          worth.flatMap((t) => t.due),
          open
        )
      : undefined;
  if (c) {
    const queueShown = shownClipsForQueue ? shownClipsForQueue() : shownClipsOf;
    for (const group of chunks(worth, 8)) {
      const voices = await Promise.all(
        group.map((t) => readConversationVoices(t.parts))
      );
      for (const [i, t] of group.entries()) {
        const done = namingsOf(t.parts, t.due, voices[i] ?? [], c, index, {
          again,
          hiding,
          readAt: found.readAt,
          shownClipsOf: queueShown,
        });
        asked.push(...done.asked);
        named += done.named;
      }
    }
  }
  return { asked, counts: { calls: asked.length, parts: named } };
}

/**
 * The night's voice namings: queued naming-card parts first, then the newest of the rest, up to `cap` calls, each
 * reply checked (`checkedVoices`) and stored. A call that fails costs that call only.
 */
export async function voiceNaming(
  work: Pick<VoiceNamingWork, "asked">,
  cap = VOICE_NAMING_CALLS,
  where = READ_REPLIES,
  step?: Step
) {
  const run =
    step ?? (await begin("voice-naming", "main", { prompts: [PROMPT] }));
  const byTime = { at: (a: NamingAsked) => a.at, size: () => 1 };
  const queued = newestWithin(
    work.asked.filter((a) => a.queued === true),
    cap,
    byTime
  );
  const rest = newestWithin(
    work.asked.filter((a) => a.queued !== true),
    Math.max(0, cap - queued.length),
    byTime
  );
  const asked = [...queued, ...rest];
  const made = await makeReplies(asked, run, where);
  return run.end({ calls: asked.length, stored: made.stored });
}

export { overlappingPhoneCallsOf } from "./naming-context";
export { readVoiceCardParts } from "./voice-card-parts";
export { requestSubjectOf } from "./voice-guesses";
