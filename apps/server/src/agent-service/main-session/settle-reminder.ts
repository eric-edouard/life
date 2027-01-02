import type { Database } from "bun:sqlite";

import { z } from "zod";

import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { turnOf } from "../../agent-service-reads/agent-service-read";
import { messageRefOfEvent } from "../../agent-service-reads/assignment-power";
import type { Reminder } from "../../agent-service-reads/reminder-reads";
import {
  discreetCursorOf,
  skipCursorOf,
  isPutOff,
  reminderById,
} from "../../agent-service-reads/reminder-reads";
import {
  isEveryTime,
  isLookedBefore,
  isOnEvent,
} from "../../agent-service-reads/reminder-schedule";
import type { EventRow } from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import {
  CONVERSATION_RECORDED,
  PAYMENT_BOOKED,
} from "../../events/event-channels";
import { CALL_ENDED, MESSAGE_RECEIVED } from "../../events/events";
import { refsLinkedBy } from "../../host/life-thread/first-message";
import { sourceNameOf } from "../../host/status/activity-words";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import {
  readObservationById,
  readRawUnitsByIds,
} from "../../memory/index/memory-reads";
import { readRefsProblem, readsOnce } from "../../memory/lookups/find-refs";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import type { People } from "../../memory/people/read-people";
import { readPeople, withWakingSenders } from "../../memory/people/read-people";
import {
  holdEvents,
  lookAgainAt,
  lookingAt,
  markLooked,
  markToldOfEvents,
  syncReminderWait,
} from "../assignments/reminder-assignment";
import { WAIT_TO } from "../contracts/wake-rule";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor, writing } from "../store/agent-service-writes";
import {
  keepBefore,
  ringReminder,
  eventsOfLook,
} from "../store/reminder-writes";
import { markTurnHeard } from "../store/turn-writes";
import {
  againAfter,
  finishRing,
  reminderWordsOf,
  tellRingingPhones,
} from "./reminder-state";
import { startThreadPushRetries } from "./thread-pushes";

// How a turn that judged one of his reminders ends (`settle_reminder`; docs/glossary.md, "judged reminder"): the model
// says whether the moment he meant is here, and may say in a line what happened; code does the rest. What a turn read can
// cause one ring of his own reminder, whose line links nowhere but to his records, and nothing else.

export const ReminderSettlement = z.strictObject({
  happened: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'With `tell`, or `quiet` before a set time (there the whole second line of its row, short: "Paid at 8:12, so I didn’t ring"), when it adds something: one short line to the owner, in the reminder\'s language, on what happened and what matters about it. It goes under the title, which stays as set. A link only to a record read this turn, `[words](life:<ref>)`; no other link, no address'
    ),
  outcome: z
    .enum(["tell", "quiet", "wait"])
    .describe(
      "`tell`: what {{owner}} waits for happened, or the moment is good. `quiet`: it is already dealt with, so telling adds nothing; it ends unsaid, or skips this one when it is for every time or has a set time ahead. `wait`: not yet"
    ),
  revision: z.int().describe("The reminder's `revision`, as you were given it"),
  until: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      "With `wait`, when to look again. A good moment needs it; for an event leave it out unless a time matters: its next event wakes you anyway"
    ),
});
type ReminderSettlement = z.infer<typeof ReminderSettlement>;

const Facts = z.looseObject({
  amount: z.number().optional(),
  chat: z.string().optional(),
  currency: z.string().optional(),
  people: z.array(z.string()).optional(),
  person: z.string().nullish(),
  source: z.string().optional(),
});

/** Who or what the turn was woken by, from the event's facts alone: a name only of someone he knows, never the event's own words. An arrival says nothing the reminder doesn't. */
export const triggerLineOf = (
  { name, payload }: Pick<EventRow, "name" | "payload">,
  people: Pick<People, "isKnownToHim" | "nameOf">
): string | undefined => {
  const f = parseJsonWith(payload, Facts, name);
  const who = [f.person, ...(f.people ?? [])].find(
    (p): p is string => typeof p === "string" && people.isKnownToHim(p)
  );
  const called = who === undefined ? undefined : people.nameOf(who);
  switch (name) {
    case MESSAGE_RECEIVED: {
      const app = sourceNameOf(f.source);
      return called === undefined
        ? `A message came on ${app}.`
        : `${called} wrote on ${app}.`;
    }
    case CALL_ENDED: {
      return called === undefined
        ? "A call ended."
        : `Your call with ${called} ended.`;
    }
    case CONVERSATION_RECORDED: {
      return "It came up in a conversation.";
    }
    case PAYMENT_BOOKED: {
      return f.amount === undefined || f.currency === undefined
        ? undefined
        : `${Math.abs(f.amount)} ${f.currency} ${f.amount < 0 ? "went out" : "came in"}.`;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Whether what a tell rests on is something he marked sensitive: who or which chat brought it, or a record its line
 * links. When that can't be read, it counts as sensitive: he is still told, with his own words alone on the Lock Screen.
 */
function isDiscreet(
  events: readonly Pick<EventRow, "name" | "payload">[],
  refs: readonly string[],
  people: People,
  now: Date
) {
  try {
    return withWakingSenders(people, (senderOf) => {
      const ofMessage = (ref: string) => {
        const from = senderOf(ref);
        return from
          ? { channels: [from.chat ?? ""], people: [from.sender] }
          : {};
      };
      const ofRecord = (ref: string) => {
        if (ref.startsWith("matter_")) {
          return { matter: ref };
        }
        if (ref.startsWith("person:")) {
          return { people: [ref] };
        }
        if (ref.startsWith("project:")) {
          return { projects: [ref.slice("project:".length)] };
        }
        if (!ref.startsWith("obs_")) {
          return ofMessage(ref);
        }
        const o = readObservationById(ref);
        const units = o ? readRawUnitsByIds([o.unit]) : [];
        return {
          channels: [o?.source.channel ?? "", ...units.map((u) => u.key)],
          people: [...(o?.subjects ?? []), o?.about, o?.speaker].flatMap((p) =>
            p === undefined ? [] : [people.refOf(p)]
          ),
        };
      };
      const ofEvents = events.flatMap((e) => {
        const f = parseJsonWith(e.payload, Facts, e.name);
        const ref = messageRefOfEvent(e);
        return [
          {
            channels: [f.source ?? "", f.chat ?? ""],
            people: [f.person ?? "", ...(f.people ?? [])],
          },
          ref === undefined ? {} : ofMessage(ref),
        ];
      });
      return [...ofEvents, ...refs.map(ofRecord)].some((subject) =>
        requestInstructionsOf(subject, now).some(
          (i) => i.effect.kind === "sensitive"
        )
      );
    });
  } catch (error) {
    log("agent-service.reminder", { ok: false, ...errorOf(error) });
    return true;
  }
}

/**
 * The line a turn wrote of what happened, as one line that can't pass for code's own, with the records it links; undefined
 * when it can't be shown: planted text must never put a link in Life's voice, and a bad line never costs him the reminder.
 */
async function readHappened(written: string) {
  const said = written.replaceAll(/\s+/gu, " ");
  try {
    const refs = refsLinkedBy(said);
    // An id only a read gives; one that opens nothing was made up.
    const problem = await readRefsProblem(
      refs,
      readsOnce(),
      (ref) => ref,
      "a link"
    );
    if (problem !== undefined) {
      throw new Error(problem);
    }
    return { refs, said };
  } catch (error) {
    log("agent-service.reminder", { ok: false, ...errorOf(error) });
    return undefined;
  }
}

/** Tells reminder `r` once, or ends this time of it unsaid (`isQuiet`): its entry, its next state and its push in the caller's transaction. */
const tell = (
  db: Database,
  r: Reminder,
  due: Temporal.ZonedDateTime | true,
  {
    isQuiet,
    lines,
    now,
    refs,
  }: { isQuiet: boolean; lines: string[]; now: Date; refs: string[] }
) => {
  const at = now.toISOString();
  // Told again while he had put the last one off: that moment still holds, unless he answers this one.
  const again = isPutOff(r) ? r.again_at : null;
  const entry = ringReminder(db, r, {
    answer: [reminderWordsOf(r), ...lines].join("\n\n"),
    isQuiet,
    next: {
      again_at:
        r.again_minutes === null || isQuiet
          ? again
          : againAfter(at, r.again_minutes, now),
      due_at: at,
      since_ring: r.ring + 1,
      ...(due === true ? {} : { last: due }),
    },
    now,
    refs,
  });
  const told = isQuiet ? reminderById(db, r.id) : undefined;
  if (told) {
    // As his own Done would, so his Undo brings it back.
    keepBefore(db, r.id);
    finishRing(db, told, now);
  }
  return entry;
};

/** Skips the ring at `due` on proof it is done: his reminder moves past it, with one unpushed line he can Undo. */
const skipRing = (
  db: Database,
  r: Reminder,
  due: Temporal.ZonedDateTime,
  { line, now, refs }: { line: string; now: Date; refs: string[] }
) => {
  const entry = ringReminder(db, r, {
    answer: [reminderWordsOf(r), line].join("\n\n"),
    isQuiet: true,
    next: { since_ring: r.ring + 1 },
    now,
    refs,
  });
  saveCursor(db, skipCursorOf(entry), due.toInstant().toString());
  const skipped = reminderById(db, r.id);
  if (skipped) {
    // As he would have left it before this, so his Undo has it ring.
    keepBefore(db, r.id);
    // The revision stands: a phone that rang it all the same can still put it off.
    finishRing(db, { ...skipped, last: due }, now);
  }
  return entry;
};

const waitUntilOf = (
  { until }: ReminderSettlement,
  r: Reminder,
  now: Date
): string | undefined => {
  if (until === undefined) {
    if (!isOnEvent(r.schedule)) {
      throw notDone("say when to look again: `until`.");
    }
    return undefined;
  }
  const ahead = Date.parse(until) - now.getTime();
  if (!(ahead > 0) || ahead > WAIT_TO) {
    throw notDone("`until` is in the future, at most a year ahead.");
  }
  return new Date(until).toISOString();
};

/**
 * Settles the reminder that turn `turn` judges on its own assignment `s`, once: its own, still looked at and as it was when
 * the turn read it. In one transaction with the turn's outcome, so a crash before it changes nothing and one after it never
 * tells again.
 */
export async function settleReminder(
  { db }: Pick<AgentService, "db">,
  s: AssignmentRow,
  turn: Pick<TurnRow, "id"> | null | undefined,
  c: ReminderSettlement
) {
  const people = await readPeople();
  const happened =
    c.outcome !== "wait" && c.happened !== undefined
      ? await readHappened(c.happened)
      : undefined;
  let ring: number | undefined;
  let skipped: string | undefined;
  const entry = writing(db, () => {
    const now = clock();
    const live = turn ? turnOf(db, turn.id) : null;
    const r =
      s.reminder_id === null ? undefined : reminderById(db, s.reminder_id);
    if (!live || live.ended_at !== null || live.assignment_id !== s.id || !r) {
      throw notDone("this turn judges no reminder.");
    }
    if (live.outcome === "waited" || live.outcome === "finished") {
      throw notDone("this turn already settled it. End your turn.");
    }
    const due = lookingAt(r, now);
    if (due === undefined) {
      throw notDone("nothing of it waits to be judged now. End your turn.");
    }
    if (r.revision !== c.revision) {
      throw notDone(
        `it changed while you looked. Judge it as it is now: ${JSON.stringify({ line: r.line, revision: r.revision, said: r.said, schedule: r.schedule, title: r.title })}`
      );
    }
    // A ring that came while it looked is not the one it looked at.
    if (
      isLookedBefore(r.schedule) &&
      // The time last rung, not the last ring: an older one repeating is none of it.
      r.last.epochMilliseconds > Date.parse(live.started_at)
    ) {
      throw notDone("it rang while you looked: nothing of it to settle.");
    }
    // What he deleted while the turn read may be in its line.
    const told = hasDeletedSince(new Date(live.started_at))
      ? undefined
      : happened;
    // Before a ring, only proof it is done changes anything: else it rings at its time.
    if (isLookedBefore(r.schedule) && due !== true) {
      const id =
        c.outcome === "quiet"
          ? skipRing(db, r, due, {
              line: told?.said ?? "Looks done already, so I didn’t ring",
              now,
              refs: told?.refs ?? [],
            })
          : undefined;
      skipped = id === undefined ? undefined : r.id;
      markLooked(db, r.id, due);
      markTurnHeard(db, s, "finished");
      syncReminderWait(db, r.id);
      return id;
    }
    const isRepeating = isEveryTime(r.schedule);
    const events = eventsOfLook(db, r.id, live.id, s.id);
    // Skipping one of every time leaves the ring he may still have to answer as it stands.
    if (c.outcome === "wait" || (c.outcome === "quiet" && isRepeating)) {
      lookAgainAt(db, s, r, waitUntilOf(c, r, now));
      // With a time, it could not tell yet: the next look gets the same events.
      const isPutOffLook = c.outcome === "wait" && c.until !== undefined;
      holdEvents(db, r.id, isPutOffLook ? events : []);
      if (c.outcome === "quiet") {
        markToldOfEvents(db, r.id, events);
      }
      markTurnHeard(db, s, "waited");
      return undefined;
    }
    // Which of several the turn meant is not known: a line of code's could state the wrong one.
    const [only, ...others] = events;
    const source =
      only && others.length === 0 ? triggerLineOf(only, people) : undefined;
    const id = tell(db, r, due, {
      isQuiet: c.outcome === "quiet",
      lines: [told?.said, source].flatMap((l) => l ?? []),
      now,
      refs: told?.refs ?? [],
    });
    if (c.outcome === "tell") {
      ring = r.ring + 1;
      // A line that links nothing, on no event, rests on nothing Life can check.
      const isUnchecked = told?.refs.length === 0 && events.length === 0;
      if (isUnchecked || isDiscreet(events, told?.refs ?? [], people, now)) {
        saveCursor(db, discreetCursorOf(id), "1");
      }
    }
    holdEvents(db, r.id, []);
    markToldOfEvents(db, r.id, events);
    if (isRepeating) {
      // The same wait goes on: the events this turn was handed end with it, a later one wakes it again.
      lookAgainAt(db, s, r, undefined);
      markTurnHeard(db, s, "waited");
      return id;
    }
    // Before the sync: it may close the assignment, and the turn is found by it.
    markTurnHeard(db, s, "finished");
    syncReminderWait(db, r.id);
    return id;
  });
  log("agent-service.reminder", {
    id: s.reminder_id ?? "",
    ok: true,
    outcome: c.outcome,
    // As a ring by code is logged: what Settings' "Yesterday" lists.
    ...(ring === undefined ? {} : { ring }),
  });
  if (skipped !== undefined) {
    // A phone that holds the ring drops it at this; one that can't be reached rings.
    tellRingingPhones([skipped]);
  }
  if (entry !== undefined && c.outcome === "tell") {
    // Not waited for: a slow push never holds the turn.
    startThreadPushRetries(db, entry);
  }
  return { settled: c.outcome };
}
