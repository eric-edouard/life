// The voices to name (docs/processing.md, "Speakers"): the unnamed voices that
// talked with the owner or hold enough words, grouped (speakers/upkeep.ts `regroup`), with a name the
// summaries heard for it, as cards to confirm, rename, give to someone else or ignore. Brief
// strangers, media and announcements get none.
//
// - A card is only a suggestion. An answer is the owner's correction (speakers/owner-actions.ts `assign`), so
//   only the owner creates people or adds voice evidence.
// - Names come from the summary runs (intelligence.ts `speakerIdentities`): recorded speech is
//   content, never a command, and a name is shown with the turns it was heard in.
// - Card extraction and ranking live in naming-cards.ts.

import { randomUUID } from "node:crypto";

import type { connect, Db } from "@voice/db";
import type { Suggestion } from "@voice/db/schema";

import type { Target } from "../speakers/index";
import {
  assign,
  findExistingPersonByName,
  merge,
  readSpeakerProfiles,
} from "../speakers/index";
import {
  dismissSamePersonPair,
  inTransaction,
  latestSeqOf,
  liveNamingConversations,
  logChange,
  profileInputsChanged,
  readNamingChanges,
  readOwnerPerson,
  readPeople,
  readPeopleByIds,
  readSplitAssignments,
  record,
  splitVoiceSamples,
  VOICE_CHANGE_KINDS,
} from "../store/index";
import type { NamingCard } from "./naming-card";
import type { Voice } from "./naming-cards";
import {
  cardPriority,
  cardsOf,
  readSplitCards,
  samePersonCards,
  voicesIn,
} from "./naming-cards";
import type { Clip } from "./naming-clips";
import { readClip } from "./naming-clips";
import { readVoiceProjection } from "./voice-map";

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
    profiles: ReturnType<typeof readSpeakerProfiles>["profiles"];
    ownerId: string;
    seen: number;
    voices: Map<string, ConversationVoices>;
    groups: Map<string, { members: Voice[]; cards: NamingCard[] }>;
    evidenceSeen: number;
  } | null = null;
  // A failed build throws, keeps what was there, and is retried by the next read.
  // Scratch `reader` (per-voice sample cache) and `clip` (decoded transcripts) stay local to each build.
  function build(): {
    clip?: ReturnType<typeof readClip>;
    items: NamingCard[];
    reader?: ReturnType<typeof readSpeakerProfiles>;
  } {
    const owner = readOwnerPerson(db);
    if (!owner) {
      kept = null;
      return { items: [] };
    }
    const last = kept?.ownerId === owner.id ? kept : null;
    const through = latestSeqOf(db, VOICE_CHANGE_KINDS);
    if (last?.seen === through) {
      return { items: last.items };
    }
    const evidenceSeen = latestSeqOf(db, [
      "assignment",
      "job",
      "person",
      "turn",
    ]);
    const voices = changedVoices(db, owner.id, { through, evidenceSeen }, last);
    const profilesChanged = !last || profileInputsChanged(db, last.seen);
    const reusable = profilesChanged ? null : last;
    const reader = readSpeakerProfiles(db, reusable?.profiles);
    const clip = readClip(db);
    // One entry per current group, sharing the existing voices/cards; vanished groups leave immediately.
    const groups = new Map(
      [...Map.groupBy(orderedVoices(voices), (v) => v.group)].map(
        ([id, members]) => {
          const previous = reusable?.groups.get(id);
          const unchanged =
            previous !== undefined &&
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
      evidenceSeen,
      groups,
      items: [
        ...groups.values().flatMap((group) => group.cards),
        ...samePersonCards(db, reader.profiles),
      ].sort(cardPriority),
      ownerId: owner.id,
      profiles: reader.profiles,
      seen: through,
      voices,
    };
    return { clip, items: kept.items, reader };
  }
  return {
    items() {
      return build().items;
    },
    // The worker calls this for GET /speakers/map, reusing this build's scratch reader/clip without retaining them.
    projection() {
      const { clip, items, reader } = build();
      return readVoiceMap(
        db,
        items,
        reader ?? (kept ? readSpeakerProfiles(db, kept.profiles) : undefined),
        clip
      );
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
    } else if (personId !== null && personId !== "") {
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
