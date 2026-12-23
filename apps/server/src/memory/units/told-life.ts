import { join } from "node:path";

import { z } from "zod";

import { readAppended } from "../../core/jsonl";
import { isoDateTime } from "../../records/fields";
import type { SourceEvent } from "../../records/source";
import type {
  Descriptor,
  Holding,
  Newest,
} from "../../sources/shared/contract";
import { MEMORY } from "../store/memory-paths";

// What he told Life in a chat with ChatGPT or Claude (`save_owner_words_to_memory`, the connector): his words, verbatim, and the question
// he answered, if any. Append-only, one synchronous line each, outside the lock like a correction. Read back as the
// source `told-life`: his lines marked (kept, never weighed), a question as the assistant's line, never his.

export const TOLD_LIFE = join(MEMORY, "told-life.jsonl");

/** `save_owner_words_to_memory`'s arguments, the connector's and the main session's: his words, and the question he answered, if any. */
export const SaveOwnerWordsToMemoryInput = z.object({
  asked: z.string().min(1).max(2000).optional(),
  said: z.string().min(1).max(8000),
});

export const ToldLife = z
  .object({
    asked: z.string().min(1).optional(),
    at: isoDateTime,
    said: z.string().min(1),
    schemaVersion: z.literal(1),
  })
  .strict();
export type ToldLife = z.infer<typeof ToldLife>;

/** Who asks in a told line: the chat's assistant, never a person. */
const ASSISTANT = "assistant";

const readAll = () =>
  readAppended<ToldLife, ToldLife[]>(
    TOLD_LIFE,
    ToldLife,
    () => [],
    (all, t) => {
      all.push(t);
    }
  );

/** The status snapshot's card: when he last told Life something. */
export const newestToldLife = (): Newest => ({
  at: readAll().at(-1)?.at ?? null,
});

/** What he told Life: how many lines, and the first, from the read-once told cache. */
export const readToldLifeHolding = (): Holding => {
  const all = readAll();
  return {
    count: all.length,
    earliest: all.map((t) => t.at).sort()[0] ?? null,
    noun: "messages",
  };
};

/** A told line's message id, from its stamp. */
export const toldLifeIdOf = (t: Pick<ToldLife, "at">) => `told-life:${t.at}`;

/** What he told Life since `since`: his words marked, each question as the assistant's line just before. */
export function readToldLife(since: Date, before?: Date): SourceEvent[] {
  return readAll().flatMap((t): SourceEvent[] => {
    if (
      Date.parse(t.at) < since.getTime() ||
      (before && Date.parse(t.at) >= before.getTime())
    ) {
      return [];
    }
    const base = { at: t.at, chat: "told-life", chatName: "Told Life" };
    const said: SourceEvent = {
      ...base,
      fromMe: true,
      id: toldLifeIdOf(t),
      marked: true,
      sender: "me",
      source: "told-life",
      text: t.said,
    };
    return t.asked
      ? [
          {
            ...base,
            fromMe: false,
            id: `${toldLifeIdOf(t)}#asked`,
            sender: ASSISTANT,
            source: "told-life",
            text: t.asked,
          },
          said,
        ]
      : [said];
  });
}

// What he told Life in a chat with ChatGPT or Claude (`save_owner_words_to_memory`): his words marked, a question as the assistant's.
export const toldLifeSource: Descriptor = {
  defaultOn: true,
  holding: readToldLifeHolding,
  kind: "chat",
  label: "Told Life",
  messageAt: (id) => {
    const told = readAll().find((t) => toldLifeIdOf(t) === id);
    return told && { first: told.at, last: told.at };
  },
  name: "told-life",
  newest: newestToldLife,
  read: readToldLife,
  silentAfter: Number.POSITIVE_INFINITY,
  toldLife: true,
};
