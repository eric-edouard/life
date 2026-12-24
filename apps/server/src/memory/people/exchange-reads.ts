import { DAY } from "../../core/clock";
import { MENTIONS_READ } from "../../records/model-analysis-result";
import type { SourceEvent } from "../../records/source";
import { chatGroups, eventKey } from "../../records/source";
import { directoryPartiesOf } from "../identity/read-truth";
import { begin, readsOf } from "../runs/run";
import { READ_REPLIES } from "../store/memory-paths";
import { dayStart } from "../time/zone-store";
import type { ChatDirectory } from "../units/changed-periods";
import { directChatsBy } from "../units/changed-periods";
import { dayUnitId } from "../units/unit-ids";
import type { WithPeople } from "./closeness";
import { batchesOf, batchLines, exchangesOf, isFinished } from "./exchanges";
import type { People } from "./read-people";
import { hasReplyFor, READS, readReplyIndex } from "./read-replies";
import type { Asked } from "./store-reply";
import { makeReplies } from "./store-reply";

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

/** How far before the night's window a read for the exchange reads starts: an exchange runs on without a 6-hour pause. */
export const EXCHANGE_READ_SLACK = 7 * DAY;

/**
 * What the mentions read has to ask, from a read of the window and a week before it (`EXCHANGE_READ_SLACK`) and the chat
 * directory (`readChatDirectory`: each chat's person and whether both sides ever wrote in it): for each person's
 * two-way one-to-one chats, the exchanges finished since the local day `from` (the night's window: a night reads only
 * what is new) that it has no stored reply for, batched per chat (`batchesOf`). Null when a source failed (an
 * exchange must never be read without one). An exchange copied in late with old times is never asked.
 * ponytail: an exchange that ran a whole week without a 6-hour pause is read from the slack's start; a longer slack if one shows.
 */
export function readExchangeReadWork(
  {
    events,
    failed,
    readAt,
  }: Pick<WithPeople, "events" | "failed"> & { readAt: Date },
  directory: Pick<ChatDirectory, "failed" | "persons" | "twoWay">,
  people: People,
  now: Date,
  from: string,
  where = READ_REPLIES
) {
  if (failed.length > 0 || directory.failed.length > 0) {
    return null;
  }
  const since = dayStart(from).toISOString();
  const index = readReplyIndex(where);
  const pending: Asked[] = [];
  for (const [ref, messages] of directChatsBy(events, directory.persons)) {
    if (!ref.startsWith("person:")) {
      continue;
    }
    const withWhom = withOf(ref.slice("person:".length), people);
    for (const [key, chat] of chatGroups(messages)) {
      const finished = directory.twoWay.has(key)
        ? exchangesOf(chat).filter(
            (x) => isFinished(x, now) && (x.at(-1)?.at ?? "") >= since
          )
        : [];
      const unread = finished.filter(
        (x) => !hasReplyFor(x.map(eventKey), MENTIONS_READ, index)
      );
      for (const batch of batchesOf(unread)) {
        pending.push({
          at: batch.at(-1)?.[0]?.at ?? "",
          call: { ...callOf(batch, withWhom), readAt },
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
