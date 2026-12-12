import { LIFE_ASKER } from "../../core/life-names";
import type { NamingQueueItem } from "../../sources/voice-server/voice-server-speakers";
import { namingQueueGuessesOf } from "../../sources/voice-server/voice-server-speakers";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { plain } from "../pages/doubts";
import type { People } from "../people/read-people";
import type { GuessedQueueItem } from "../people/voice-guesses";
import {
  voiceConfirmationRefOf,
  voiceSuggestionOf,
} from "../people/voice-guesses";
import { voicePersonOf } from "../people/who";
import { localDate } from "../time/zone-store";
import type { Quote } from "./owner-request-quotes";
import type { RequestForOwner } from "./requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "./requests-for-owner";

// The voice checks: each voice the voice server asks him to name, as one of the checks (`requestsForOwnerOf`).

/**
 * A queue item's clips and evidence as a card shows them: one of a recording holding words he deleted goes. A turn's key
 * is `<job>:<turn>` (`deletions.ts`) and evidence names no turn, so its whole recording answers for it.
 */
export const shownClipsOf = (
  item: Pick<NamingQueueItem, "clips" | "evidence" | "voices">,
  d: Deletions = deletionsNow()
) => {
  const touched = (jobId: string) =>
    [...d.refs, ...d.cuts.keys()].some((ref) => ref.startsWith(`${jobId}:`));
  const jobs = new Map(item.voices.map((v) => [v.conversationId, v.jobId]));
  // A clip of no audio names no recording of its own: any recording of the item gone answers for it, as evidence's does.
  const gone = item.voices.some((v) => touched(v.jobId));
  return {
    clips: item.clips.filter((c) =>
      c.audio ? !touched(c.audio.jobId) : !gone
    ),
    evidence: item.evidence.filter(
      (e) => !touched(jobs.get(e.conversationId) ?? "")
    ),
  };
};

const voiceQuestionOf = (known: string | null, who: string | null) => {
  if (!who) {
    return "Who is this?";
  }
  return known === OWNER ? "Is this you?" : `Is this ${who}?`;
};

/** Every voice the voice server asks him to name, none left out but those he called several people (not asked in v1: one answer would give them all to one). */
export const voiceConfirmationsOf = (
  people: Pick<People, "nameOf" | "names" | "partyOf" | "refOf" | "resolve">,
  voices: readonly GuessedQueueItem[]
) =>
  voices
    .filter((item) => item.kind !== "several")
    .map((item) => {
      const { clips, evidence } = shownClipsOf(item);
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
        // The people it could be are `likelyPeople`, Life's suggestion first; "Yes" only when that suggestion is in use.
        options: LIFE_OWNER_REQUESTS.voice.options.filter(
          (o) => who || o.id !== "is-them"
        ),
        question: voiceQuestionOf(known, who),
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
