// The voices to name (docs/processing.md, "Speakers"): the unnamed voices that
// talked with the owner or hold enough words, grouped (speakers/upkeep.ts `regroup`), with a name the
// summaries heard for it, as cards to confirm, rename, give to someone else or ignore. Brief
// strangers, media and announcements get none.
//
// - A card is only a suggestion. An answer is the owner's correction (speakers/owner-actions.ts `assign`), so
//   only the owner creates people or adds voice evidence.
// - Names come from the summary runs (intelligence.ts `speakerIdentities`): recorded speech is
//   content, never a command, and a name is shown with the turns it was heard in.

import { randomUUID } from "node:crypto";

import type { connect, Db } from "@voice/db";
import type {
  Suggestion,
  speakerAssignments,
  voiceSamples,
} from "@voice/db/schema";

import type { Result } from "../intelligence/index";
import { latestValid } from "../intelligence/index";
import type { ProfilesByModel, Target } from "../speakers/index";
import {
  assign,
  closeProfilePairs,
  findExistingPersonByName,
  isCalled,
  merge,
  readSpeakerProfiles,
} from "../speakers/index";
import {
  dismissSamePersonPair,
  inTransaction,
  isRejected,
  latestSeqOf,
  liveNamingConversations,
  logChange,
  profileInputsChanged,
  readDismissedSamePersonPairs,
  readJobAssignments,
  readNamingChanges,
  readOwnerPerson,
  readOwnTurns,
  readPeople,
  readPeopleByIds,
  readSplitAssignments,
  record,
  splitVoiceSamples,
  turnKey,
  VOICE_CHANGE_KINDS,
  voiceId,
} from "../store/index";
import type { LoadedTurn } from "../transcribe/index";
import { loadTurns } from "../transcribe/index";
import type { NamingCard } from "./naming-card";
import type { Clip } from "./naming-clips";
import { cardClips, readClip } from "./naming-clips";
import { NAMING } from "./naming-thresholds";
import { isLikelyOf, rankedOf } from "./sounds-like";
import { readVoiceProjection } from "./voice-map";

interface Voice {
  conversationId: string;
  exchanges: number;
  // Its unnamed group across conversations, or itself.
  group: string;
  jobId: string;
  // What the summaries called it, weighed by its talk.
  kind: string | null;
  // What the summaries heard, one per run (null: nothing).
  names: (string | null)[];
  people: (string | null)[];
  quotes: Suggestion["evidence"];
  seconds: number;
  // Called several people before the multi-select (`mixed`): asked again, who.
  several: boolean;
  speakerLabel: string;
  // Whether the summaries say it talks with the owner; null from runs that don't say.
  withOwner: boolean | null;
  // Count each stored turn once, even if conversations overlap.
  words: Map<string, number>;
}

// One conversation's unnamed voices, each with the turns it traded with the owner: a turn
// right before or after one of the owner's, across recording boundaries within the same conversation.
function voicesOf(
  conversationId: string,
  turns: LoadedTurn[],
  ownerId: string,
  groups: Map<string, string>,
  skipped: Set<string>,
  skippedTurns: Set<string>,
  mixed: Set<string>
) {
  const voices = new Map<string, Voice>();
  for (const [i, t] of turns.entries()) {
    const label = t.person ? null : t.speakerLabel;
    const k = label && voiceId(t.ref.jobId, label);
    if (
      label &&
      k &&
      !skipped.has(k) &&
      !skippedTurns.has(turnKey(t.ref.jobId, t.ref.turnIndex))
    ) {
      const voice =
        voices.get(k) ??
        newVoice(conversationId, t, label, groups.get(k) ?? k, mixed.has(k));
      voice.seconds += t.endSeconds - t.startSeconds;
      voice.words.set(turnKey(t.ref.jobId, t.ref.turnIndex), t.words.length);
      voice.exchanges += [turns[i - 1], turns[i + 1]].filter(
        (o) => o?.person?.id === ownerId
      ).length;
      voices.set(k, voice);
    }
  }
  return voices;
}

const newVoice = (
  conversationId: string,
  t: LoadedTurn,
  speakerLabel: string,
  group: string,
  several: boolean
): Voice => ({
  conversationId,
  exchanges: 0,
  group,
  jobId: t.ref.jobId,
  kind: null,
  names: [],
  people: [],
  quotes: [],
  seconds: 0,
  several,
  speakerLabel,
  withOwner: null,
  words: new Map(),
});

// The turns a run cites (its own turn ids), as quotes.
function quotes(
  ids: number[],
  runTurns: { jobId: string; turnIndex: number }[],
  byRef: Map<string, LoadedTurn>,
  conversationId: string
): Suggestion["evidence"] {
  return ids.flatMap((id) => {
    const ref = runTurns[id];
    const turn = ref && byRef.get(turnKey(ref.jobId, ref.turnIndex));
    return turn
      ? [
          {
            at: turn.ref.capturedAt,
            conversationId,
            text: turn.text.slice(0, NAMING.quoteChars),
          },
        ]
      : [];
  });
}

// What the latest summary run said about each voice: its kind, a name with the turns it was
// heard in (a run cites turns only for a name), the owner's person it seems to be.
function heardIn(
  run: Result | null,
  runTurns: { jobId: string; turnIndex: number }[],
  turns: LoadedTurn[],
  voices: Map<string, Voice>
) {
  const byRef = new Map(
    turns.map((t) => [turnKey(t.ref.jobId, t.ref.turnIndex), t])
  );
  for (const s of run?.speakerIdentities ?? []) {
    const voice = voices.get(voiceId(s.jobId, s.speakerLabel));
    if (voice) {
      voice.kind = s.kind;
      voice.withOwner = s.withOwner ?? voice.withOwner;
      voice.people.push(s.personId);
      voice.names.push(s.name);
      voice.quotes.push(
        ...quotes(s.evidenceTurnIds, runTurns, byRef, voice.conversationId)
      );
    }
  }
}

// The value said most often, ignoring case.
const mostOf = (values: (string | null)[]) =>
  [
    ...Map.groupBy(
      values.filter((v) => v !== null),
      (v) => v.toLowerCase()
    ).values(),
  ].sort((a, b) => b.length - a.length)[0]?.[0] ?? null;

// A group of voices as a card, its id the group's, or why it gets none.
function judge(
  group: string,
  voices: Voice[],
  words: number
): Suggestion | "media" | "stranger" {
  const seconds = voices.reduce((sum, v) => sum + v.seconds, 0);
  const exchanges = voices.reduce((sum, v) => sum + v.exchanges, 0);
  const media = voices
    .filter((v) => v.kind === "media" || v.kind === "announcement")
    .reduce((sum, v) => sum + v.seconds, 0);
  if (media * 2 > seconds) {
    return "media";
  }
  // Turns next to the owner's can be people nearby talking among themselves: when the
  // summaries say none talks with him, enough words still warrant asking for a name.
  const told = voices.filter((v) => v.withOwner !== null);
  const overheard = told.length > 0 && !told.some((v) => v.withOwner);
  if (overheard && words < NAMING.minWords) {
    return "stranger";
  }
  if (voices.some((v) => v.several)) {
    // Called several people before: asked again who, once media and overheard checks pass.
    return { ...cardOf(group, voices, seconds, exchanges), kind: "several" };
  }
  if (
    words < NAMING.minWords &&
    (exchanges < NAMING.minExchanges || seconds < NAMING.minSeconds)
  ) {
    return "stranger";
  }
  return cardOf(group, voices, seconds, exchanges);
}

function cardOf(
  group: string,
  voices: Voice[],
  seconds: number,
  exchanges: number
): Suggestion {
  const personId = mostOf(voices.flatMap((v) => v.people));
  return {
    conversations: new Set(voices.map((v) => v.conversationId)).size,
    evidence: voices.flatMap((v) => v.quotes).slice(0, NAMING.quotes),
    exchanges,
    id: group,
    kind: personId ? "known_person" : "new_person",
    name: mostOf(voices.flatMap((v) => v.names)),
    personId,
    seconds: Math.round(seconds),
    voices: voices.map(({ conversationId, jobId, speakerLabel }) => ({
      conversationId,
      jobId,
      speakerLabel,
    })),
  };
}

// Split groups are map-only cards; their members include every sample, even past the clip cut.
function readSplitCards(
  rows: (typeof speakerAssignments.$inferSelect)[],
  samples: (typeof voiceSamples.$inferSelect)[],
  clip: ReturnType<typeof readClip>
) {
  const byTurn = Map.groupBy(samples, (s) => turnKey(s.jobId, s.turnIndex));
  return [...Map.groupBy(rows, (r) => r.candidateId)].flatMap(
    ([group, members]) => {
      const voices: Voice[] = [];
      const clips: Clip[] = [];
      const memberSamples: (typeof voiceSamples.$inferSelect)[] = [];
      for (const row of members) {
        if (row.turnIndex === null) {
          continue;
        }
        const found = clip({ jobId: row.jobId, turnIndex: row.turnIndex });
        if (!found) {
          continue;
        }
        const voice = newVoice(
          found.conversationId,
          found.turn,
          row.speakerLabel,
          group ?? row.id,
          false
        );
        voice.seconds = found.turn.endSeconds - found.turn.startSeconds;
        voice.words.set(
          turnKey(row.jobId, row.turnIndex),
          found.turn.words.length
        );
        voices.push(voice);
        clips.push(found.clip);
        memberSamples.push(
          ...(byTurn.get(turnKey(row.jobId, row.turnIndex)) ?? [])
        );
      }
      const seconds = voices.reduce((sum, v) => sum + v.seconds, 0);
      const words = voices.reduce(
        (sum, v) => sum + [...v.words.values()].reduce((a, b) => a + b, 0),
        0
      );
      const card: NamingCard = {
        // Map point/card ids are strings: turns/ reserves the split-group namespace.
        ...cardOf(`turns/${group}`, voices, seconds, 0),
        clips,
        isLikely: false,
        likely: [],
        words,
      };
      return clips.length > 0
        ? [
            {
              card: { ...card, scope: "turns" as const },
              samples: memberSamples,
            },
          ]
        : [];
    }
  );
}

// The unnamed voices of conversation `id`, with what its summary said about them.
function voicesIn(db: Db, id: string, ownerId: string) {
  const loaded = loadTurns(db, id)?.turns ?? [];
  const jobs = [...new Set(loaded.map((t) => t.ref.jobId))];
  const assignments = readJobAssignments(db, jobs);
  const rows = assignments.filter((r) => r.turnIndex === null);
  const skippedTurns = readOwnTurns(db, assignments);
  const groups = new Map(
    rows.flatMap((r) =>
      r.source === "recognized" && r.candidateId && !r.mixed
        ? [[voiceId(r.jobId, r.speakerLabel), r.candidateId]]
        : []
    )
  );
  // The owner already answered for it, or it sounds like someone he said isn't anyone he knows:
  // never asked. One called several people (`mixed`) is asked again.
  const skipped = new Set(
    rows.flatMap((r) =>
      r.source === "owner" || isRejected(r)
        ? [voiceId(r.jobId, r.speakerLabel)]
        : []
    )
  );
  const mixed = new Set(
    rows.flatMap((r) => (r.mixed ? [voiceId(r.jobId, r.speakerLabel)] : []))
  );
  const run = latestValid(db, id);
  // A mixed voice is asked about named or not.
  const turns = loaded.map((t) =>
    mixed.has(voiceId(t.ref.jobId, t.speakerLabel ?? ""))
      ? { ...t, person: null }
      : t
  );
  const mine = voicesOf(
    id,
    turns,
    ownerId,
    groups,
    skipped,
    skippedTurns,
    mixed
  );
  heardIn(run?.result ?? null, run?.turns ?? [], loaded, mine);
  return [...mine.values()];
}

// The owner person, whose turns "talks with the owner" counts against.

// Unnamed voices as cards with the words naming them unlocks; media and brief strangers get none. A group
// spans conversations (and days) through its unnamed group.
function suggest(
  db: Db,
  voices: Voice[],
  reader: ReturnType<typeof readSpeakerProfiles>
) {
  // A card no summary tied to a person may still sound like one, the owner included: then it
  // asks "Is this X?" rather than calling them new.
  const soundsLike = reader.match;
  const everyone = readPeople(db);
  // A heard name that is already the person's says nothing new ("Jojo" for Marie-Jo): no name.
  const news = (name: string | null, personId: string) => {
    const person = everyone.find((p) => p.id === personId);
    return name && person && isCalled(person, name) ? null : name;
  };
  const suggestions = [...Map.groupBy(voices, (v) => v.group)].flatMap(
    ([group, members]) => {
      const words = [
        ...new Map(members.flatMap((v) => [...v.words])).values(),
      ].reduce((sum, count) => sum + count, 0);
      const verdict = judge(group, members, words);
      return typeof verdict === "string"
        ? []
        : [
            {
              card: ((): Suggestion => {
                const personId = verdict.personId ?? soundsLike(verdict.voices);
                return personId && verdict.kind !== "several"
                  ? {
                      ...verdict,
                      kind: "known_person" as const,
                      name: news(verdict.name, personId),
                      personId,
                    }
                  : verdict;
              })(),
              words,
            },
          ];
    }
  );
  return suggestions;
}

// Every live conversation, including historical voices still waiting for a name.

// Only eligible, returned cards get clips. Playable cards first, then those with samples (names
// to offer, a profile to teach), then the most words a name unlocks: the first card is useful.
function cardsOf(
  db: Db,
  voices: Voice[],
  reader: ReturnType<typeof readSpeakerProfiles>,
  clip: ReturnType<typeof readClip>
) {
  const clipsOf = cardClips(db, reader, clip);
  return suggest(db, voices, reader)
    .map(({ card, words }) => {
      const ranked = rankedOf(reader.samples(card.voices), reader.profiles);
      return {
        card: {
          ...card,
          clips: clipsOf(card),
          isLikely:
            card.kind === "known_person" && isLikelyOf(ranked, card.personId),
          likely: ranked.map((p) => p.personId),
        },
        words,
      };
    })

    .map(({ card, words }) => ({ ...card, words }));
}

// Pairs of distinct people whose profile centroids are within `samePersonThreshold`, flagged once (#266).
function samePersonCards(db: Db, profiles: ProfilesByModel): NamingCard[] {
  const pairs = closeProfilePairs(profiles);
  if (pairs.length === 0) {
    return [];
  }
  const personIds = [
    ...new Set(pairs.flatMap((p) => [p.intoPersonId, p.fromPersonId])),
  ];
  const dismissed = readDismissedSamePersonPairs(db, personIds);
  const byId = new Map(readPeople(db).map((p) => [p.id, p]));
  return pairs.flatMap(({ fromPersonId, intoPersonId }) => {
    if (
      dismissed.has(`${intoPersonId}:${fromPersonId}`) ||
      dismissed.has(`${fromPersonId}:${intoPersonId}`)
    ) {
      return [];
    }
    const into = byId.get(intoPersonId);
    const from = byId.get(fromPersonId);
    if (!(into && from)) {
      return [];
    }
    return [
      {
        clips: [],
        conversations: 0,
        evidence: [],
        exchanges: 0,
        id: `same-person:${intoPersonId}:${fromPersonId}`,
        isLikely: true,
        kind: "same_person" as const,
        likely: [intoPersonId, fromPersonId],
        name: from.name,
        personId: intoPersonId,
        seconds: 0,
        voices: [],
        words: 0,
      },
    ];
  });
}

const cardPriority = (a: NamingCard, b: NamingCard) =>
  Number(b.clips.some((c) => c.audio || c.at)) -
    Number(a.clips.some((c) => c.audio || c.at)) ||
  Number(b.likely.length > 0) - Number(a.likely.length > 0) ||
  b.words - a.words;

export function readVoiceMap(
  db: Db,
  cards: NamingCard[],
  reader = readSpeakerProfiles(db),
  clip = readClip(db)
) {
  // Only split members need a separate read; speaker-card samples were decoded by the queue.
  const splitRows = readSplitAssignments(db);
  const samples = splitVoiceSamples(db, splitRows);
  return readVoiceProjection(
    db,
    [
      ...cards.map((card) => ({
        card: { ...card, scope: "speaker" as const },
        samples: reader.samples(card.voices),
      })),
      ...readSplitCards(splitRows, samples, clip),
    ],
    reader.profiles
  );
}

interface ConversationVoices {
  started: number;
  voices: Voice[];
}

// Preserve SQLite's (capture start, id) order, including ties, when an edit moves a conversation.
// Empty conversations need no cache entry: the next logged change still finds them by id.
const orderedVoices = (rows: Map<string, ConversationVoices>): Voice[] =>
  [...rows]
    .sort(
      ([a, left], [b, right]) =>
        left.started - right.started || (a < b ? -1 : Number(a > b))
    )
    .flatMap(([, row]) => row.voices);

const changedVoices = (
  db: ReturnType<typeof connect>,
  owner: string,
  { through, evidenceSeen }: { through: number; evidenceSeen: number },
  last: {
    seen: number;
    evidenceSeen: number;
    voices: Map<string, ConversationVoices>;
  } | null
): Map<string, ConversationVoices> => {
  const rows = last
    ? readNamingChanges(
        db,
        last.seen,
        through,
        evidenceSeen !== last.evidenceSeen
      )
    : liveNamingConversations(db);
  const current = new Map(last?.voices);
  for (const { id, started } of rows) {
    const voices = started === null ? [] : voicesIn(db, id, owner);
    if (voices.length > 0) {
      current.set(id, { started: Number(started), voices });
    } else {
      current.delete(id);
    }
  }
  return current;
};

// One queue per read-only worker. Cold reads page through the live set. On a change, only affected
// conversations are read again. Rebuild changed groups and invalidate all rankings on profile changes.
export function namingQueue(db: ReturnType<typeof connect>) {
  let kept: {
    items: ReturnType<typeof cardsOf>;
    reader: ReturnType<typeof readSpeakerProfiles>;
    clip: ReturnType<typeof readClip>;
    ownerId: string;
    seen: number;
    voices: Map<string, ConversationVoices>;
    groups: Map<string, { members: Voice[]; cards: NamingCard[] }>;
    evidenceSeen: number;
  } | null = null;
  return {
    // A failed build throws, keeps what was there, and is retried by the next read.
    items() {
      const owner = readOwnerPerson(db);
      if (!owner) {
        kept = null;
        return [];
      }
      const last = kept?.ownerId === owner.id ? kept : null;
      const through = latestSeqOf(db, VOICE_CHANGE_KINDS);
      if (last?.seen === through) {
        return last.items;
      }
      const evidenceSeen = latestSeqOf(db, [
        "assignment",
        "job",
        "person",
        "turn",
      ]);
      const voices = changedVoices(
        db,
        owner.id,
        { through, evidenceSeen },
        last
      );
      const profilesChanged = !last || profileInputsChanged(db, last.seen);
      const reusable = profilesChanged ? null : last;
      const reader =
        last?.evidenceSeen === evidenceSeen
          ? last.reader
          : readSpeakerProfiles(db, reusable?.reader.profiles);
      const clip = readClip(db);
      // One entry per current group, sharing the existing voices/cards; vanished groups leave immediately.
      const groups = new Map(
        [...Map.groupBy(orderedVoices(voices), (v) => v.group)].map(
          ([id, members]) => {
            const previous = reusable?.groups.get(id);
            const unchanged =
              previous &&
              previous.members.length === members.length &&
              members.every((v, i) => v === previous.members[i]);
            return [
              id,
              unchanged
                ? previous
                : { cards: cardsOf(db, members, reader, clip), members },
            ] as const;
          }
        )
      );
      kept = {
        clip,
        evidenceSeen,
        groups,
        items: [
          ...groups.values().flatMap((group) => group.cards),
          ...samePersonCards(db, reader.profiles),
        ].sort(cardPriority),
        ownerId: owner.id,
        reader,
        seen: through,
        voices,
      };
      return kept.items;
    },
    // The worker calls this after items(), reusing that build's parsed samples and clips.
    projection() {
      const items = this.items();
      return readVoiceMap(db, items, kept?.reader, kept?.clip);
    },
  };
}

export type CardAnswer =
  | { kind: "confirm"; name: string }
  | { kind: "assign"; personId: string }
  | { kind: "stranger" }
  | { kind: "media" }
  | { kind: "not_relevant" }
  | { kind: "several"; people: string[]; unknown: boolean }
  | { kind: "same_person"; intoPersonId: string; fromPersonId: string }
  | { kind: "different_people"; intoPersonId: string; fromPersonId: string };

// The person an answer already names: the one picked, or the one whose name or alias the owner
// typed, so a nickname never makes a second person.
function existingPerson(db: Db, action: CardAnswer) {
  if (action.kind === "assign") {
    return action.personId;
  }
  if (action.kind !== "confirm") {
    return null;
  }
  // ponytail: every person read to match in JS (Unicode case); a few hundred rows at most.
  return findExistingPersonByName(readPeople(db), action.name)?.id ?? null;
}

// "Several people": who, named passage by passage in place, and the one besides the owner to
// fall back on in a closed set (owner, Oct 15).
export function severalTarget(
  db: Db,
  { people: ids, unknown }: { people: string[]; unknown: boolean }
): Target {
  const chosen = readPeopleByIds(db, ids);
  const [other, more] = chosen.filter((p) => !p.isOwner);
  return {
    candidates: { people: chosen.map((p) => p.id).sort(), unknown },
    kind: "several",
    personId: unknown || more ? null : (other?.id ?? null),
  };
}

// The owner's answer for a group of voices: a new person named `name`, the person `personId`,
// nobody they know, a video or TV playing (left out of summaries and search, never evidence), or
// several people. Each voice becomes the owner's correction of a whole speaker, so voice evidence
// moves as it always does. Returns the person they went to, or
// null when no voice is a speaker of its transcript.
export function answerVoices(
  db: Db,
  voices: Pick<Suggestion["voices"][number], "jobId" | "speakerLabel">[],
  action: CardAnswer
) {
  if (action.kind === "same_person") {
    const merged = merge(db, action.intoPersonId, action.fromPersonId);
    if (!merged) {
      return null;
    }
    record(db, "voices.answered", { action: action.kind, voices: 0 });
    return { personId: merged.id };
  }
  if (action.kind === "different_people") {
    if (
      action.intoPersonId === action.fromPersonId ||
      readPeopleByIds(db, [action.intoPersonId, action.fromPersonId]).length < 2
    ) {
      return null;
    }
    inTransaction(db, (tx) => {
      dismissSamePersonPair(tx, action.intoPersonId, action.fromPersonId);
      logChange(tx, "person", [action.intoPersonId, action.fromPersonId]);
    });
    record(db, "voices.answered", { action: action.kind, voices: 0 });
    return { personId: null };
  }
  const several = action.kind === "several" ? severalTarget(db, action) : null;
  let personId = existingPerson(db, action);
  let answered = 0;
  for (const voice of voices) {
    let target: Target = { kind: "unknown" };
    if (several) {
      target = several;
    } else if (action.kind === "media" || action.kind === "not_relevant") {
      target = { kind: action.kind };
    } else if (personId) {
      target = { kind: "person", personId };
    } else if (action.kind === "confirm") {
      target = { id: randomUUID(), kind: "new", name: action.name };
    }
    const rows = assign(db, {
      jobId: voice.jobId,
      speakerLabel: voice.speakerLabel,
      target,
      turnIndex: null,
    });
    if (!Array.isArray(rows)) {
      continue;
    }
    answered += 1;
    if (target.kind === "new") {
      personId =
        rows.find(
          (r) => r.speakerLabel === voice.speakerLabel && r.turnIndex === null
        )?.personId ?? null;
    }
  }
  record(db, "voices.answered", {
    action: action.kind,
    voices: answered,
  });
  return answered > 0 ? { personId } : null;
}

// Whether a turn is one of the clips of the cached voice map's cards (a map token reaches only those).
export const isTurnOnMap = (
  map:
    | {
        cards: {
          clips: Pick<Clip, "jobId" | "speakerLabel" | "turnIndex">[];
        }[];
      }
    | null
    | undefined,
  turn: { jobId: string; speakerLabel: string; turnIndex?: number }
) =>
  Boolean(
    map?.cards.some((card) =>
      card.clips.some(
        (clip) =>
          clip.jobId === turn.jobId &&
          clip.speakerLabel === turn.speakerLabel &&
          clip.turnIndex === turn.turnIndex
      )
    )
  );

// The map credential can correct only a displayed turn; every named candidate must exist.
export function answerTranscriptSpeaker(
  db: Db,
  input: {
    jobId: string;
    speakerLabel: string;
    turnIndex?: number;
    target:
      | Exclude<Target, { kind: "several" }>
      | { kind: "several"; people: string[]; unknown: boolean };
    mapRequired: boolean;
    map: () => Parameters<typeof isTurnOnMap>[0];
  },
  changed: () => void
) {
  const { target, jobId, speakerLabel, turnIndex } = input;
  if (
    input.mapRequired &&
    !isTurnOnMap(input.map(), { jobId, speakerLabel, turnIndex })
  ) {
    return "outside_map" as const;
  }
  const owned = target.kind === "several" ? severalTarget(db, target) : target;
  if (
    target.kind === "several" &&
    owned.kind === "several" &&
    owned.candidates.people.length < new Set(target.people).size
  ) {
    return { error: "not_found" as const, message: "no such person" };
  }
  const result = assign(db, {
    jobId,
    speakerLabel,
    target: owned,
    turnIndex: turnIndex ?? null,
  });
  changed();
  return result;
}
