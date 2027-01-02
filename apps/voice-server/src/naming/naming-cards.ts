// Voice extraction from conversation turns and summary runs, card judgment, split-group cards,
// and same-person pair suggestions for the naming queue.

import type { Db } from "@voice/db";
import type {
  Suggestion,
  speakerAssignments,
  voiceSamples,
} from "@voice/db/schema";

import { type Result, latestValid } from "../intelligence/index";
import {
  closeProfilePairs,
  isCalled,
  type ProfilesByModel,
  type readSpeakerProfiles,
} from "../speakers/index";
import {
  isRejected,
  readDismissedSamePersonPairs,
  readJobAssignments,
  readOwnTurns,
  readPeople,
  turnKey,
  voiceId,
} from "../store/index";
import type { LoadedTurn } from "../transcribe/index";
import { loadTurns } from "../transcribe/index";
import type { NamingCard } from "./naming-card";
import type { Clip, readClip } from "./naming-clips";
import { cardClips } from "./naming-clips";
import { NAMING } from "./naming-thresholds";
import { isLikelyOf, rankedOf } from "./sounds-like";

export interface Voice {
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
    const k =
      label !== null && label.length > 0 ? voiceId(t.ref.jobId, label) : null;
    if (
      label !== null &&
      label.length > 0 &&
      k !== null &&
      k.length > 0 &&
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
  const overheard = told.length > 0 && !told.some((v) => v.withOwner === true);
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
    kind:
      personId !== null && personId.length > 0 ? "known_person" : "new_person",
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
export function readSplitCards(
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
export function voicesIn(db: Db, id: string, ownerId: string) {
  const loaded = loadTurns(db, id)?.turns ?? [];
  const jobs = [...new Set(loaded.map((t) => t.ref.jobId))];
  const assignments = readJobAssignments(db, jobs);
  const rows = assignments.filter((r) => r.turnIndex === null);
  const skippedTurns = readOwnTurns(db, assignments);
  const groups = new Map(
    rows.flatMap((r) =>
      r.source === "recognized" &&
      r.candidateId !== null &&
      r.candidateId.length > 0 &&
      !r.mixed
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
    return name !== null && name.length > 0 && person && isCalled(person, name)
      ? null
      : name;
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
                return personId !== null &&
                  personId.length > 0 &&
                  verdict.kind !== "several"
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

// Only eligible, returned cards get clips. Playable cards first, then those with samples (names
// to offer, a profile to teach), then the most words a name unlocks: the first card is useful.
export function cardsOf(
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
export function samePersonCards(
  db: Db,
  profiles: ProfilesByModel
): NamingCard[] {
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

export const cardPriority = (a: NamingCard, b: NamingCard) =>
  Number(
    b.clips.some(
      (c) =>
        (c.audio !== null && c.audio.length > 0) ||
        (c.at !== null && c.at.length > 0)
    )
  ) -
    Number(
      a.clips.some(
        (c) =>
          (c.audio !== null && c.audio.length > 0) ||
          (c.at !== null && c.at.length > 0)
      )
    ) ||
  Number(b.likely.length > 0) - Number(a.likely.length > 0) ||
  b.words - a.words;
