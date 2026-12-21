import { MIN } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import type { Episode } from "../../records/episode";
import type { Unit } from "../../records/unit";
import type {
  ClipBefore,
  NamingQueueItem,
} from "../../sources/voice-server/voice-server-speakers";
import { namingQueueGuessesOf } from "../../sources/voice-server/voice-server-speakers";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone, refKeyOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { readEpisodesByIds, readRawUnitsByIds } from "../index/memory-reads";
import { plain } from "../pages/doubts";
import type { People } from "../people/read-people";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceSuggestionOf,
} from "../people/voice-guesses";
import { voicePersonOf } from "../people/who";
import { localDate } from "../time/zone-store";
import { episodeSpanOf } from "../units/episode-span";
import { sourceOf } from "../units/sources";
import { voiceUnitId } from "../units/unit-ids";
import type { Quote } from "./owner-request-quotes";
import type { RequestForOwner } from "./requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "./requests-for-owner";

// The voice checks: each voice the voice server asks him to name, as one of the checks (`requestsForOwnerOf`).

interface LoadedVoiceDeletionScope {
  deletedEpisodes: Episode[];
  deletedUnits: Unit[];
  units: Unit[];
  unitsById: ReadonlyMap<string, Unit>;
}

/** Lazy deletion scope over deleted units and deleted episodes resolved by id: never touches disk until queried, needs no turn timestamps, and never scans every file. */
export type VoiceDeletionScope = () => LoadedVoiceDeletionScope;

const EMPTY_LOADED_SCOPE: LoadedVoiceDeletionScope = {
  deletedEpisodes: [],
  deletedUnits: [],
  units: [],
  unitsById: new Map(),
};

const EMPTY_SCOPE: VoiceDeletionScope = () => EMPTY_LOADED_SCOPE;

/**
 * Builds a lazy deletion scope resolved strictly by the deleted `unit_` and `ep_` ids in `d.refs`,
 * loading deleted episodes via `readEpisodesByIds(ids, [])` and only the referenced units via `readRawUnitsByIds`.
 * Works with or without turn timestamps (so timeless `at: null` clips and evidence stay hidden) and never scans every file.
 */
export function voiceDeletionScopeOf(d: Deletions): VoiceDeletionScope {
  const deletedUnitIds: string[] = [];
  const deletedEpisodeIds: string[] = [];
  for (const ref of d.refs) {
    if (ref.startsWith("unit_")) {
      deletedUnitIds.push(ref);
    } else if (ref.startsWith("ep_")) {
      deletedEpisodeIds.push(ref);
    }
  }
  if (deletedUnitIds.length === 0 && deletedEpisodeIds.length === 0) {
    return EMPTY_SCOPE;
  }
  const deletedUnitSet = new Set(deletedUnitIds);
  let loaded: LoadedVoiceDeletionScope | undefined;
  return () => {
    if (loaded !== undefined) {
      return loaded;
    }
    const deletedEpisodes =
      deletedEpisodeIds.length > 0
        ? readEpisodesByIds(deletedEpisodeIds, [])
        : [];
    const unitIds = [
      ...new Set([
        ...deletedUnitIds,
        ...deletedEpisodes.flatMap((ep) => ep.units),
      ]),
    ];
    const units = unitIds.length > 0 ? readRawUnitsByIds(unitIds) : [];
    const deletedUnits = units.filter((u) => deletedUnitSet.has(u.id));
    const unitsById = new Map(units.map((u) => [u.id, u]));
    loaded = { deletedEpisodes, deletedUnits, units, unitsById };
    return loaded;
  };
}

const unitMatchesTurn = (
  u: Unit,
  conversationId: string | undefined,
  at: string | null | undefined,
  turnRef: string | undefined
): boolean => {
  if (turnRef !== undefined && u.refs.some((r) => refKeyOf(r) === turnRef)) {
    return true;
  }
  if (
    sourceOf(u.source).kind === "voice" &&
    conversationId !== undefined &&
    u.key === conversationId
  ) {
    return at === undefined || at === null || at === ""
      ? true
      : u.start <= at && at <= u.end;
  }
  return false;
};

interface VoiceTurnTarget {
  at?: string | null;
  conversationId?: string;
  jobId?: string;
  turnIndex?: number;
}

const directVoiceDeletionOf = (target: VoiceTurnTarget, d: Deletions) => {
  const turnRef =
    target.jobId !== undefined && target.turnIndex !== undefined
      ? `${target.jobId}:${target.turnIndex}`
      : undefined;
  const dayUnit =
    target.conversationId !== undefined &&
    target.conversationId !== "" &&
    target.at !== undefined &&
    target.at !== null &&
    target.at !== ""
      ? voiceUnitId(target.conversationId, localDate(target.at))
      : undefined;
  const isDeleted =
    (turnRef !== undefined && (isGone(turnRef, d) || isCut(turnRef, d))) ||
    (dayUnit !== undefined && isGone(dayUnit, d));
  return { dayUnit, isDeleted, turnRef };
};

const turnUnitIdsOf = (
  dayUnit: string | undefined,
  units: ReturnType<VoiceDeletionScope>["units"],
  target: VoiceTurnTarget,
  turnRef: string | undefined
): Set<string> => {
  const turnUnits = new Set<string>();
  if (dayUnit !== undefined) {
    turnUnits.add(dayUnit);
  }
  for (const u of units) {
    if (unitMatchesTurn(u, target.conversationId, target.at, turnRef)) {
      turnUnits.add(u.id);
    }
  }
  return turnUnits;
};

const episodeCoversTurnAt = (
  ep: ReturnType<VoiceDeletionScope>["deletedEpisodes"][number],
  turnUnits: ReadonlySet<string>,
  atMs: number,
  unitsById: ReturnType<VoiceDeletionScope>["unitsById"]
): boolean => {
  if (!ep.units.some((uId) => turnUnits.has(uId))) {
    return false;
  }
  if (
    ep.start?.includes(" ") &&
    ep.end?.includes(" ") &&
    Number.isFinite(atMs)
  ) {
    const { from, to } = episodeSpanOf(ep, unitsById);
    if (from !== undefined && from !== "" && to !== undefined && to !== "") {
      const startMs = Date.parse(from);
      const endMs = Date.parse(to);
      return startMs <= atMs && atMs < endMs + MIN;
    }
  }
  return true;
};

/**
 * Whether a voice turn (a clip or its `before` turn) is hidden by any deletion in `d`:
 * direct turn deletion/cut (`jobId:turnIndex`), conversation-day unit deletion, frozen chapter unit deletion, or episode deletion.
 */
export function isVoiceTurnDeleted(
  target: VoiceTurnTarget,
  d: Deletions = deletionsNow(),
  scope?: VoiceDeletionScope
): boolean {
  const { dayUnit, isDeleted, turnRef } = directVoiceDeletionOf(target, d);
  if (isDeleted) {
    return true;
  }
  const resolved = (scope ?? voiceDeletionScopeOf(d))();
  if (
    resolved.deletedUnits.some((u) =>
      unitMatchesTurn(u, target.conversationId, target.at, turnRef)
    )
  ) {
    return true;
  }
  if (resolved.deletedEpisodes.length === 0) {
    return false;
  }
  const turnUnits = turnUnitIdsOf(dayUnit, resolved.units, target, turnRef);
  if (turnUnits.size === 0) {
    return false;
  }
  const atMs =
    target.at !== undefined && target.at !== null && target.at !== ""
      ? Date.parse(target.at)
      : Number.NaN;
  return resolved.deletedEpisodes.some((ep) =>
    episodeCoversTurnAt(ep, turnUnits, atMs, resolved.unitsById)
  );
}

/**
 * Sanitizes a clip's immediately preceding turn for `RequestForOwner.clips[].before`:
 * omits it when empty or when the preceding turn, its unit/chapter, or its episode was deleted or cut in Life,
 * resolves `by` in `Said.by` shape ("You" for owner, person name, or null) from `personId` alone, and strips internal turn/person ids.
 */
export function shownClipBeforeOf(
  before: ClipBefore | null | undefined,
  d: Deletions = deletionsNow(),
  people?: Pick<People, "nameOf" | "resolve">,
  names?: Readonly<Record<string, string>>,
  conversationId?: string,
  scope?: VoiceDeletionScope
): { by: string | null; text: string } | undefined {
  if (before === null || before === undefined || before.text.trim() === "") {
    return undefined;
  }
  if (
    isVoiceTurnDeleted(
      {
        at: before.at,
        conversationId,
        jobId: before.jobId,
        turnIndex: before.turnIndex,
      },
      d,
      scope
    )
  ) {
    return undefined;
  }
  let by: string | null = null;
  if (before.personId !== null) {
    const voiceName = names?.[before.personId];
    const ref =
      people === undefined
        ? null
        : voicePersonOf(people.resolve, before.personId, voiceName);
    if (ref === OWNER) {
      by = "You";
    } else if (ref !== null && people !== undefined) {
      by = people.nameOf(ref);
    } else {
      by = voiceName ?? null;
    }
  }
  return { by, text: before.text };
}

/**
 * A queue item's clips and evidence as a card shows them: one of a recording holding words he deleted goes,
 * any clip whose turn, unit/chapter, or episode was deleted goes, and any clip's preceding turn (`before`) is omitted
 * when deleted or cut. A turn's key is `<job>:<turn>` (`deletions.ts`) and evidence names no turn, so its whole recording
 * or conversation unit/episode answers for it.
 */
export const shownClipsOf = (
  item: Pick<NamingQueueItem, "clips" | "evidence" | "voices"> & {
    names?: Record<string, string>;
  },
  d: Deletions = deletionsNow(),
  people?: Pick<People, "nameOf" | "resolve">,
  sharedScope?: VoiceDeletionScope
) => {
  const touched = (jobId: string) =>
    [...d.refs, ...d.cuts.keys()].some((ref) => ref.startsWith(`${jobId}:`));
  const jobs = new Map(item.voices.map((v) => [v.conversationId, v.jobId]));
  const conversationsByJob = new Map(
    item.voices.map((v) => [v.jobId, v.conversationId])
  );
  // A clip of no audio names no recording of its own: any recording of the item gone answers for it, as evidence's does.
  const gone = item.voices.some((v) => touched(v.jobId));
  const scope = sharedScope ?? voiceDeletionScopeOf(d);
  const clipConversationOf = (c: NamingQueueItem["clips"][number]) => {
    const jobId = c.jobId ?? c.audio?.jobId;
    return (
      c.conversationId ??
      (jobId ? conversationsByJob.get(jobId) : undefined) ??
      item.voices[0]?.conversationId
    );
  };
  return {
    clips: item.clips
      .filter((c) => {
        if (c.audio ? touched(c.audio.jobId) : gone) {
          return false;
        }
        return !isVoiceTurnDeleted(
          {
            at: c.at,
            conversationId: clipConversationOf(c),
            jobId: c.jobId ?? c.audio?.jobId,
            turnIndex: c.turnIndex,
          },
          d,
          scope
        );
      })
      .map((c): RequestForOwner["clips"][number] => {
        const before = shownClipBeforeOf(
          c.before,
          d,
          people,
          item.names,
          clipConversationOf(c),
          scope
        );
        const clip: RequestForOwner["clips"][number] = {
          at: c.at,
          audio: c.audio,
          text: c.text,
          until: c.until,
          words: c.words,
        };
        if (before !== undefined) {
          clip.before = before;
        }
        return clip;
      }),
    evidence: item.evidence.filter(
      (e) =>
        !(
          touched(jobs.get(e.conversationId) ?? "") ||
          isVoiceTurnDeleted(
            {
              at: e.at,
              conversationId: e.conversationId,
              jobId: jobs.get(e.conversationId),
            },
            d,
            scope
          )
        )
    ),
  };
};

/**
 * Builds one shared lazy deletion scope for an entire queue so deleted unit/episode reads happen at most once per queue.
 * When `d` is omitted, re-reads `deletionsNow()` on each item and refreshes the scope only if `corrections.jsonl` changed mid-run.
 */
export function shownClipsForQueueOf<
  I extends Pick<NamingQueueItem, "clips" | "evidence" | "voices"> & {
    names?: Record<string, string>;
  },
>(d?: Deletions, people?: Pick<People, "nameOf" | "resolve">) {
  let cachedDeletions: Deletions | undefined;
  let cachedScope: VoiceDeletionScope | undefined;
  return (item: I) => {
    const current = d ?? deletionsNow();
    if (current !== cachedDeletions || cachedScope === undefined) {
      cachedDeletions = current;
      cachedScope = voiceDeletionScopeOf(current);
    }
    return shownClipsOf(item, current, people, cachedScope);
  };
}

/** What a voice sounds like when Life is sure it is no one he knows: a sure `media` or `stranger` consensus with no person suggested, and no strong sound match to a known person saying otherwise. */
const soundsLikeOf = (
  people: Pick<People, "names" | "resolve">,
  item: GuessedQueueItem,
  who: string | null
): "media" | "stranger" | undefined => {
  const c = item.consensus;
  if (
    who ||
    c?.confidence !== "sure" ||
    (c.kind !== "media" && c.kind !== "stranger")
  ) {
    return undefined;
  }
  const sound =
    item.isLikely && item.personId
      ? voicePersonOf(
          people.resolve,
          item.personId,
          item.names?.[item.personId]
        )
      : null;
  return sound && (sound === OWNER || people.names.has(sound))
    ? undefined
    : c.kind;
};

/** The answer a voice that sounds like TV or a stranger offers first. */
const SOUNDS_LIKE_ANSWER = {
  media: "media",
  stranger: "not-anyone-i-know",
} as const;

const voiceQuestionOf = (
  known: string | null,
  who: string | null,
  soundsLike: "media" | "stranger" | undefined
) => {
  if (soundsLike) {
    return soundsLike === "media"
      ? "Is this TV or video?"
      : "Is this a stranger?";
  }
  if (!who) {
    return "Who is this?";
  }
  return known === OWNER ? "Is this you?" : `Is this ${who}?`;
};

/** Every voice the voice server asks him to name, none left out but those he called several people (not asked in v1: one answer would give them all to one). */
export const voiceConfirmationsOf = (
  people: Pick<People, "nameOf" | "names" | "partyOf" | "refOf" | "resolve">,
  voices: readonly GuessedQueueItem[]
) => {
  const shown = shownClipsForQueueOf(undefined, people);
  return voices
    .filter((item) => item.kind !== "several")
    .map((item) => {
      const { clips, evidence } = shown(item);
      const known = voiceSuggestionOf(people, item);
      // Put Life's suggestion (`known`) first so `likelyPeople[0]` always matches `subject` when "is-them" is offered.
      const likely = [
        ...(known ? [known] : []),
        ...namingQueueGuessesOf(item).flatMap((id) => {
          const ref = voicePersonOf(people.resolve, id, item.names?.[id]);
          return ref ? [ref] : [];
        }),
      ]
        .filter((ref, i, all) => all.indexOf(ref) === i)
        .slice(0, 5)
        .map(people.partyOf);
      const [first] = evidence;
      const who = known ? people.nameOf(known) : null;
      // Sure it is TV or a stranger only when no one he knows is among the people it may be.
      const soundsLike = likely.length
        ? undefined
        : soundsLikeOf(people, item, who);
      // "Yes" only when a suggestion is in use; what it sounds like first when Life hears TV or a stranger, so the phone fills that answer.
      const offered = LIFE_OWNER_REQUESTS.voice.options.filter(
        (o) => who || o.id !== "is-them"
      );
      const answerFirst = soundsLike ? SOUNDS_LIKE_ANSWER[soundsLike] : null;
      const check: Omit<
        RequestForOwner,
        "cardVersion" | "confirm" | "lifeLinks" | "matter"
      > = {
        about: item.name ? [item.name] : [],
        asker: LIFE_ASKER,
        at: null,
        clips,
        context: `${LIFE_OWNER_REQUESTS.voice.context} Heard in ${item.conversations} conversations, ${item.words} words.`,
        conversations: item.conversations,
        deadline: null,
        draft: null,
        goal: null,
        group: "voice",
        kind: "voice",
        likelyPeople: likely,
        links: [],
        notSent: null,
        onMatters: [],
        onSilence: null,
        // The people it could be are `likelyPeople`, Life's suggestion first.
        options: [
          ...offered.filter((o) => o.id === answerFirst),
          ...offered.filter((o) => o.id !== answerFirst),
        ],
        question: voiceQuestionOf(known, who, soundsLike),
        ref: voiceConfirmationRefOf(people, item),
        ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
        said: null,
        since: null,
        // The person Life suggests, what makes it a guess in use; null: none (`openingPartOf`).
        subject: who ? known : null,
        title: LIFE_OWNER_REQUESTS.voice.title,
        voiceGuesses: (item.guessed ?? []).flatMap((r) => {
          const ref = r === "me" ? OWNER : people.refOf(r);
          return ref === OWNER || people.names.has(ref)
            ? [
                {
                  person: people.partyOf(ref),
                  why: item.whys?.[ref] ?? item.whys?.[r] ?? null,
                },
              ]
            : [];
        }),
      };
      const quote: Quote | undefined = first && {
        text: first.text,
        where: `a recorded conversation, ${first.at ? plain(localDate(first.at)) : "date unknown"}`,
      };
      return {
        check,
        day: item.clips.reduce(
          (m, k) => (k.at && localDate(k.at) > m ? localDate(k.at) : m),
          ""
        ),
        quote,
      };
    });
};
