import { MIN } from "../../core/clock";
import { readSpokenTurns } from "../../sources/voice-server/voice-server-conversations";
import {
  readJobMonths,
  readNamingQueueNow,
  voiceKey,
} from "../../sources/voice-server/voice-server-speakers";
import type { openStore } from "../../sources/voice-server/voice-store";
import {
  readStore,
  withCaughtUpStore,
} from "../../sources/voice-server/voice-store";
import { READ_REPLIES } from "../store/memory-paths";
import { voiceNames } from "../units/voice-units";
import type { People } from "./read-people";
import type { SpokenPart } from "./spoken-conversations";
import { readSpokenParts, spokenConversationsOf } from "./spoken-conversations";
import { voiceSuggestionOf, withVoiceGuesses } from "./voice-guesses";

/** The talk around a card's recording its read shows, each side. */
const AROUND = 5 * MIN;
/** The most recordings read for one card, those of its clips first: what he hears on it. */
const RECORDINGS_A_CARD = 3;

/**
 * The stretches of talk around the recordings of each voice card that would ask "Who is this?" (`voiceSuggestionOf` null),
 * whatever their age, as conversations of one part each for `readVoiceNamingWork`. A whole day's talk excerpted around
 * twenty voices showed four lines of his own voice; here the voice is kept and unprefixed even when the voice server heard
 * it as not talking with him, since his own unnamed voice always is.
 */
export async function readVoiceCardParts(
  now: Date,
  people: Pick<People, "nameOf" | "names" | "refOf" | "resolve" | "truth">,
  where = READ_REPLIES,
  open: () => ReturnType<typeof openStore> = readStore
): Promise<SpokenPart[][]> {
  const queue = (await readNamingQueueNow()).filter(
    (i) => i.kind !== "several"
  );
  if (queue.length === 0) {
    return [];
  }
  const guessed = await withVoiceGuesses(
    queue,
    where,
    (jobs) => readJobMonths(jobs, open),
    undefined,
    people
  );
  const wanted = guessed
    .filter((item) => voiceSuggestionOf(people, item) === null)
    .flatMap((item) => {
      const heard = new Set(item.clips.map((c) => c.audio?.jobId));
      return item.voices
        .toSorted(
          (a, b) => Number(heard.has(b.jobId)) - Number(heard.has(a.jobId))
        )
        .slice(0, RECORDINGS_A_CARD);
    });
  if (wanted.length === 0) {
    return [];
  }
  const conversations = spokenConversationsOf(
    await withCaughtUpStore(
      (store) => readSpokenTurns(store, voiceNames(people.truth)),
      open
    ),
    now
  );
  const parts: SpokenPart[][] = [];
  for (const { jobId, speakerLabel } of wanted) {
    const turns = conversations.find((c) => c.some((t) => t.jobId === jobId));
    const own = turns?.filter((t) => t.jobId === jobId) ?? [];
    const from = Date.parse(own[0]?.at ?? "") - AROUND;
    const to = Date.parse(own.at(-1)?.end ?? own.at(-1)?.at ?? "") + AROUND;
    const around =
      turns?.filter((t) => {
        const at = Date.parse(t.at);
        return at >= from && at <= to;
      }) ?? [];
    if (around.length > 0) {
      const read = await readSpokenParts(
        around,
        people,
        new Set([voiceKey(jobId, speakerLabel)])
      );
      parts.push(read);
    }
  }
  return parts.filter((p) => p.length > 0);
}
