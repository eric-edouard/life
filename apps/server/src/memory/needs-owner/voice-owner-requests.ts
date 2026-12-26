import { LIFE_ASKER } from "../../core/life-names";
import type {
  ClipBefore,
  NamingQueueItem,
} from "../../voice-server/voice-server-speakers";
import {
  namingQueueGuessesOf,
  voiceKey,
} from "../../voice-server/voice-server-speakers";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import type { VoiceDeletionScope } from "../index/voice-deletion-scope";
import {
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import { plain } from "../pages/doubts";
import type { People } from "../people/read-people";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceSuggestionOf,
} from "../people/voice-guesses";
import { voicePersonOf } from "../people/who";
import { localDate } from "../time/zone-store";
import { turnsWithDeletedTwin } from "../units/twin-deletions";
import type { Quote } from "./owner-request-quotes";

export type { VoiceDeletionScope } from "../index/voice-deletion-scope";
export {
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";

// The voice checks: each voice the voice server asks him to name, as one of the checks (`requestsForOwnerOf`).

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
 * when deleted or cut, here or in the other recording of that moment. A turn's key is `<job>:<turn>` (`deletions.ts`) and evidence names no turn, so its whole recording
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
  const deletedTurns = [
    ...d.refs,
    ...d.cuts.keys(),
    ...turnsWithDeletedTwin(
      [
        ...item.voices.map((v) => v.jobId),
        ...item.clips.flatMap((c) => c.audio?.jobId ?? []),
      ],
      d
    ).keys(),
  ];
  const touched = (jobId: string) =>
    deletedTurns.some((ref) => ref.startsWith(`${jobId}:`));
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
      (jobId !== undefined && jobId !== ""
        ? conversationsByJob.get(jobId)
        : undefined) ??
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
        const clipJobId = c.jobId ?? c.audio?.jobId;
        if (
          clipJobId !== undefined &&
          clipJobId !== "" &&
          c.speakerLabel !== undefined &&
          c.speakerLabel !== ""
        ) {
          clip.voiceKey = voiceKey(clipJobId, c.speakerLabel);
        }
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
    (who !== null && who !== "") ||
    c?.confidence !== "sure" ||
    (c.kind !== "media" && c.kind !== "stranger")
  ) {
    return undefined;
  }
  const sound =
    item.isLikely && item.personId !== null && item.personId !== ""
      ? voicePersonOf(
          people.resolve,
          item.personId,
          item.names?.[item.personId]
        )
      : null;
  return sound !== null &&
    sound !== "" &&
    (sound === OWNER || people.names.has(sound))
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
  if (soundsLike !== undefined) {
    return soundsLike === "media"
      ? "Is this TV or video?"
      : "Is this a stranger?";
  }
  if (who === null || who === "") {
    return "Who is this?";
  }
  return known === OWNER ? "Is this you?" : `Is this ${who}?`;
};

const VOICE_SAME_PERSON_REF = /^voice:same-person:([^:]+):([^:]+)$/;

/** Ref for an acoustic duplicate-profile (`same_person`) voice card, bound to both voice person ids. */
export const voiceSamePersonRefOf = (
  intoPersonId: string,
  fromPersonId: string
) => `voice:same-person:${intoPersonId}:${fromPersonId}`;

/** Parses a `voice:same-person:<intoPersonId>:<fromPersonId>` ref; returns null for other refs. */
export const parseVoiceSamePersonRef = (
  ref: string
): { fromPersonId: string; intoPersonId: string } | null => {
  const match = VOICE_SAME_PERSON_REF.exec(ref);
  const intoPersonId = match?.[1];
  const fromPersonId = match?.[2];
  return intoPersonId !== undefined &&
    intoPersonId !== "" &&
    fromPersonId !== undefined &&
    fromPersonId !== ""
    ? { fromPersonId, intoPersonId }
    : null;
};

/** Whether `ref` identifies an acoustic duplicate-profile voice card. */
export const isVoiceSamePersonRef = (ref: string): boolean =>
  VOICE_SAME_PERSON_REF.test(ref);

/** Pair ids of a `same_person` queue item (`personId` + the other id in `likely`). */
export const voiceSamePersonIdsOf = (
  item: Pick<NamingQueueItem, "kind" | "likely" | "personId">
): { fromPersonId: string; intoPersonId: string } | null => {
  if (
    item.kind !== "same_person" ||
    item.personId === null ||
    item.personId === ""
  ) {
    return null;
  }
  const fromPersonId = item.likely.find((id) => id !== item.personId);
  return fromPersonId !== undefined && fromPersonId !== ""
    ? { fromPersonId, intoPersonId: item.personId }
    : null;
};

const samePersonVoiceCardOf = (
  people: Pick<People, "nameOf" | "names" | "partyOf" | "refOf" | "resolve">,
  item: GuessedQueueItem
) => {
  const ids = voiceSamePersonIdsOf(item);
  if (!ids) {
    return null;
  }
  const { fromPersonId, intoPersonId } = ids;
  const intoRef = voicePersonOf(
    people.resolve,
    intoPersonId,
    item.names?.[intoPersonId]
  );
  const fromRef = voicePersonOf(
    people.resolve,
    fromPersonId,
    item.names?.[fromPersonId] ?? item.name ?? undefined
  );
  const labelOf = (ref: string | null, fallback: string) =>
    ref === OWNER
      ? "you"
      : ref !== null && ref !== ""
        ? people.nameOf(ref)
        : fallback;
  const intoName = labelOf(
    intoRef,
    item.names?.[intoPersonId] ?? "this person"
  );
  const fromName = labelOf(
    fromRef,
    item.names?.[fromPersonId] ?? item.name ?? "this voice"
  );
  const question =
    intoName === "you" && fromName === "you"
      ? "Are these two voice profiles both you?"
      : intoName === "you"
        ? `Is ${fromName} also you?`
        : fromName === "you"
          ? `Is ${intoName} also you?`
          : `Are ${intoName} and ${fromName} the same person?`;
  const likelyPeople = [intoRef, fromRef]
    .filter((ref): ref is string => ref !== null && ref !== "")
    .filter((ref, idx, all) => all.indexOf(ref) === idx)
    .map(people.partyOf);
  const check: Omit<
    RequestForOwner,
    "cardVersion" | "confirm" | "lifeLinks" | "matter"
  > = {
    about: [intoName, fromName].filter((n) => n !== "you"),
    asker: LIFE_ASKER,
    at: null,
    clips: [],
    context:
      "Their voices sound very similar; merging combines their voice profiles.",
    deadline: null,
    draft: null,
    goal: null,
    group: "same person",
    kind: "voice",
    likelyPeople,
    links: [],
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [...LIFE_OWNER_REQUESTS["same person"].options],
    question,
    ref: voiceSamePersonRefOf(intoPersonId, fromPersonId),
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    said: null,
    since: null,
    subject: intoRef,
    title: LIFE_OWNER_REQUESTS["same person"].title,
  };
  return { check, day: "", quote: undefined };
};

/** Every voice the voice server asks him to name, none left out but those he called several people (not asked in v1: one answer would give them all to one). */
export const voiceConfirmationsOf = (
  people: Pick<People, "nameOf" | "names" | "partyOf" | "refOf" | "resolve">,
  voices: readonly GuessedQueueItem[]
) => {
  const shown = shownClipsForQueueOf(undefined, people);
  return voices
    .filter((item) => item.kind !== "several")
    .flatMap((item) => {
      if (item.kind === "same_person") {
        const card = samePersonVoiceCardOf(people, item);
        return card ? [card] : [];
      }
      const { clips, evidence } = shown(item);
      const known = voiceSuggestionOf(people, item);
      // Put Life's suggestion (`known`) first so `likelyPeople[0]` always matches `subject` when "is-them" is offered.
      const likely = [
        ...(known !== null && known !== "" ? [known] : []),
        ...namingQueueGuessesOf(item).flatMap((id) => {
          const ref = voicePersonOf(people.resolve, id, item.names?.[id]);
          return ref !== null && ref !== "" ? [ref] : [];
        }),
      ]
        .filter((ref, i, all) => all.indexOf(ref) === i)
        .slice(0, 5)
        .map(people.partyOf);
      const [first] = evidence;
      const who = known !== null && known !== "" ? people.nameOf(known) : null;
      const hasWho = who !== null && who !== "";
      // `item.likely` is an unthresholded picker order (`rankedOf`), never a match threshold; `soundsLikeOf` checks `who` and strong acoustic `isLikely`.
      const soundsLike = soundsLikeOf(people, item, who);
      // "Yes" only when a suggestion is in use; "Different people" only when the card spans multiple clips or recordings;
      // what it sounds like first when Life hears TV or a stranger, so the phone fills that answer.
      const hasMultipleClips = clips.length > 1 || item.voices.length > 1;
      const offered = LIFE_OWNER_REQUESTS.voice.options.filter(
        (o) =>
          (hasWho || o.id !== "is-them") &&
          (hasMultipleClips || o.id !== "different-people")
      );
      const answerFirst =
        soundsLike !== undefined ? SOUNDS_LIKE_ANSWER[soundsLike] : null;
      const check: Omit<
        RequestForOwner,
        "cardVersion" | "confirm" | "lifeLinks" | "matter"
      > = {
        about: item.name !== null && item.name !== "" ? [item.name] : [],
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
        // The person Life suggests, what makes it a guess in use; null: none.
        subject: hasWho ? known : null,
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
        where: `a recorded conversation, ${first.at !== null && first.at !== "" ? plain(localDate(first.at)) : "date unknown"}`,
      };
      return [
        {
          check,
          day: item.clips.reduce(
            (m, k) =>
              k.at !== null && k.at !== "" && localDate(k.at) > m
                ? localDate(k.at)
                : m,
            ""
          ),
          quote,
        },
      ];
    });
};
