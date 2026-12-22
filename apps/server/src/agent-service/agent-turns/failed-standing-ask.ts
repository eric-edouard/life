import type { Database } from "bun:sqlite";

import type { EventRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  eventRefOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { readHandedByTurn } from "../../agent-service-reads/requested-work";
import { noticesOf } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import {
  cardNotifyNow,
  pushLevelOf,
} from "../../host/owner-requests/owner-request-push";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isGone } from "../../memory/corrections/deletions";
import { isStandingAskOf } from "../../memory/matters/matter-direct";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import { readPeople } from "../../memory/people/read-people";
import type { WakingSender } from "../../memory/people/read-waking-sender";
import { withWakingSenders } from "../../memory/people/read-waking-sender";
import { parseRef } from "../../memory/refs/refs";
import { titleOfMatter } from "../../records/matter-event";
import { messageRefOfEvent } from "../assignments/assignment-power";
import { oweThreadPush } from "../store/thread-push-queue";
import { insertNoticeEntry } from "../store/thread-writes";

// A standing ask (docs/glossary.md) whose work ends without a result: no words of his to answer under, so it is told as
// a notice of its own on his thread, once a matter until a turn on it runs to its end again.

type HandedEvent = Pick<EventRow, "name" | "payload">;

/** The events turn `turn` was handed, begun or not; read before it closes (`closeTurn` drops an unbegun turn's). */
const handedTo = (db: Database, turn: number, assignment: string) =>
  db
    .query<HandedEvent, [string, number]>(
      `select e.name, e.payload from event e where e.assignment_id = ? and ${eventRefOf("e")} in (select ref from turn_input where turn_id = ? and source = 'event')`
    )
    .all(assignment, turn);

/** When a turn last ran to its end (`ran`) and last failed, by its matter and its agent's runtime. */
const lastTurnsOf = (db: Database) =>
  db
    .query<
      { at: string; matter: string | null; ran: number; runtime: string },
      []
    >(
      "select t.matter_id as matter, a.runtime, t.outcome not in ('failed', 'cut') as ran, max(t.ended_at) as at from turn t join agent a on a.id = t.agent_id where t.ended_at is not null group by 1, 2, 3"
    )
    .all();

/**
 * How to tell him should turn `turn`'s work, on his standing ask, end now without a result, called with why in the
 * transaction that closes it. None on work he opened himself, nor unless the newest message that work took in is an ask
 * that still holds. `isOutage`: its provider or T3 failed it, not its work, so one push stands for every matter it hits.
 */
export async function readFailedStandingAsk(
  db: Database,
  turn: number,
  isOutage: boolean
): Promise<((why: string) => void) | undefined> {
  const s = assignmentOf(db, turnOf(db, turn)?.assignment_id ?? "");
  if (!s || s.matter_id === null || s.opened_by === "owner") {
    return undefined;
  }
  const matterNow = readMergedInto();
  const matter = readMatterById(matterNow(s.matter_id));
  const refs = [handedTo(db, turn, s.id), ...readHandedByTurn(db, s)]
    .map((events) => events.flatMap((e) => messageRefOfEvent(e) ?? []))
    .find((r) => r.length > 0);
  if (!matter || refs === undefined) {
    return undefined;
  }
  const people = await readPeople();
  const ask = withWakingSenders(people, (senderOf) =>
    refs
      .flatMap((ref) => {
        const from = senderOf(ref);
        return from &&
          isStandingAskOf(matter, {
            source: { ...from, sourceRef: ref },
            why: "news",
          })
          ? [{ from, ref }]
          : [];
      })
      .at(-1)
  );
  if (ask === undefined) {
    return undefined;
  }
  const now = clock();
  const notifyOf = await cardNotifyNow(now);
  // As a card's push: none on a sensitive subject (`gateRequest`), nor from a chat he muted (`pushNew`).
  const isPushed = (on: string, ref: string, from: WakingSender) => {
    const read = parseRef(ref);
    const draft = {
      channel: "source" in read ? read.source : undefined,
      chat: from.chat,
    };
    const lines = requestInstructionsOf(
      { draft, matter: on, people: [from.sender] },
      now
    );
    const notify = notifyOf(draft);
    return (
      notify !== "off" &&
      !lines.some((i) => i.effect.kind === "sensitive") &&
      pushLevelOf({ deadline: null, notify }, lines, now) !== "passive"
    );
  };
  const runtime = agentOf(db, s.agent_id)?.runtime ?? "";
  return (why) => {
    const turns = lastTurnsOf(db);
    const hasRunSince = (
      at: string,
      on: (t: (typeof turns)[number]) => boolean
    ) =>
      turns.some(
        (t) => t.ran === 1 && Date.parse(t.at) > Date.parse(at) && on(t)
      );
    const isHere = (id: string | null) => matterNow(id ?? "") === matter.id;
    // One whose message he deleted since is hidden from him: it tells of nothing.
    const notices = noticesOf(db).filter(
      (n) => !isGone(n.message, deletionsNow())
    );
    if (
      notices.some(
        (n) => isHere(n.matter) && !hasRunSince(n.at, (t) => isHere(t.matter))
      )
    ) {
      return;
    }
    // The same outage of the same runtime, told by a push that went.
    const isPushedAlready = withWakingSenders(people, (senderOf) =>
      notices.some((n) => {
        const from = senderOf(n.message);
        return (
          isOutage &&
          from !== undefined &&
          n.answer.endsWith(why) &&
          turns.some(
            (t) => !t.ran && t.matter === n.matter && t.runtime === runtime
          ) &&
          !hasRunSince(n.at, (t) => t.runtime === runtime) &&
          isPushed(n.matter, n.message, from)
        );
      })
    );
    const at = clock();
    const entry = insertNoticeEntry(db, {
      answer: `Life couldn’t finish “${titleOfMatter(matter)}”, which ${people.nameOf(ask.from.sender)} asked for. ${why}`,
      at: at.toISOString(),
      refs: [ask.ref, matter.id],
    });
    if (!isPushedAlready && isPushed(matter.id, ask.ref, ask.from)) {
      oweThreadPush(db, "thread.failed", entry, at);
    }
  };
}
