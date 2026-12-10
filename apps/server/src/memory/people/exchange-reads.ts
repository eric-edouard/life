import { MENTIONS_READ } from "../../records/read-reply";
import { chatGroups, eventKey, type SourceEvent } from "../../records/source";
import { directoryPartiesOf } from "../identity/read-truth";
import { begin, readsOf } from "../runs/run";
import { READ_REPLIES } from "../store/memory-paths";
import { dayStart } from "../time/zone-store";
import { dayUnitId } from "../units/unit-ids";
import { directChats, type WithPeople } from "./closeness";
import {
  batchesOf,
  batchLines,
  exchangesOf,
  isFinished,
  isTwoWay,
} from "./exchanges";
import type { People } from "./read-people";
import {
  type Asked,
  makeReplies,
  READS,
  readReplyIndex,
  replyOf,
} from "./read-replies";

// The exchange reads (docs/glossary.md): the mentions read of every finished exchange of a person's two-way one-to-one
// chats, each reply stored by `memory/people/read-replies.ts`; the moves are worked out from it when read (`checkedMoves`),
// never stored.

/** Who a person is, as a read is told: their name and what they are to him in his directory. */
export interface With {
  name: string;
  relation: string | null;
}
export const withOf = (known: string, people: People): With => ({
  name: people.nameOf(`person:${known}`),
  relation:
    directoryPartiesOf(people.truth).find((p) => p.id === known)?.relation ??
    null,
});

/** One call: what the model is shown, the key of each message its lines are, and where each exchange starts in them. */
export function callOf(batch: SourceEvent[][], withWhom: With) {
  const { lines, messages, starts } = batchLines(batch, (e) =>
    e.fromMe ? "me" : withWhom.name
  );
  return {
    firstAt: messages[0]?.at ?? "",
    input: { lines, with: withWhom },
    keys: messages.map(eventKey),
    reads: readsOf(
      batch.flat().map((e) => ({ source: e.source, unit: dayUnitId(e) }))
    ),
    starts,
  };
}

export type ExchangeReadWork = ReturnType<typeof readExchangeReadWork>;

/**
 * What the mentions read has to ask, from a read of every year (`readWithPeople(new Date(0))`): for each person's
 * two-way one-to-one chats, the exchanges finished since the local day `from` (the night's window: a night reads only
 * what is new) that it has no stored reply for, batched per chat (`batchesOf`). Null when a source failed (an
 * exchange must never be read without one). An exchange copied in late with old times is never asked.
 */
export function readExchangeReadWork(
  { events, failed }: Pick<WithPeople, "events" | "failed">,
  people: People,
  now: Date,
  from: string,
  where = READ_REPLIES
) {
  if (failed.length > 0) {
    return null;
  }
  const since = dayStart(from).toISOString();
  const index = readReplyIndex(where);
  const pending: Asked[] = [];
  for (const [ref, messages] of directChats(events, people.resolve)) {
    if (!ref.startsWith("person:")) {
      continue;
    }
    const withWhom = withOf(ref.slice("person:".length), people);
    for (const chat of chatGroups(messages).values()) {
      const finished = isTwoWay(chat)
        ? exchangesOf(chat).filter(
            (x) => isFinished(x, now) && (x.at(-1)?.at ?? "") >= since
          )
        : [];
      const unread = finished.filter(
        (x) => !replyOf(x.map(eventKey), MENTIONS_READ, index)
      );
      for (const batch of batchesOf(unread)) {
        pending.push({
          at: batch.at(-1)?.[0]?.at ?? "",
          call: callOf(batch, withWhom),
          read: MENTIONS_READ,
        });
      }
    }
  }
  return pending;
}

/** The night's exchange reads: what is due (`readExchangeReadWork`), asked and stored. A failure costs that call only. */
export async function exchangeReads(pending: NonNullable<ExchangeReadWork>) {
  const step = await begin("exchange-reads", "main", {
    prompts: [READS.mentions.prompt],
  });
  return step.end({
    calls: pending.length,
    stored: (await makeReplies(pending, step)).stored,
  });
}
