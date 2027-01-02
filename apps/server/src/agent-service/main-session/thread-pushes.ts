import { entriesHeldByMainTurn } from "../../agent-service-reads/main-turn-hold";
import {
  isRingOver,
  reminderOfEntry,
  reminderPushIdOf,
} from "../../agent-service-reads/reminder-reads";
import { tokensRungFor } from "../../agent-service-reads/reminder-ringing";
import { isEntryOpen } from "../../agent-service-reads/thread-history-reads";
import {
  threadEntryOf,
  threadPushIdOf,
} from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOnlyWhatHeAsks } from "../../core/settings";
import { isGoneOf } from "../../host/life-thread/life-thread";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import { deletionsNow } from "../../memory/corrections/corrections";
import {
  notifyPhone,
  notifyRemovals,
} from "../../phone-push/voice-server-push";
import type { AgentService } from "../store/agent-service-writes";
import type { UnsentThreadPush } from "../store/thread-push-queue";
import {
  readOwedRemovals,
  readUnsentThreadPushes,
  replaceUnsentThreadPush,
  retryBackoffMs,
  settleOwedRemovals,
  UNSENT_THREAD_PUSH_FOR_MS,
} from "../store/thread-push-queue";

// The thread's notifications: an opaque id and a kind, never his words (SECURITY.md, "What leaves the Mac"). His phone reads the
// entry itself. The one push with words is his Live Activity's, composed and sent apart (`live-activities.ts`).

type ThreadPush = UnsentThreadPush["kind"] | "thread.heard";

// Apple accepting the push says nothing about whether the phone displayed it.
async function pushThread(
  stage: ThreadPush,
  entryId: number,
  pushId = threadPushIdOf(entryId),
  except?: string[],
  isSoundless = false
) {
  const push = {
    kind: stage,
    pushId,
    ...(isSoundless ? { level: "passive" as const } : {}),
  };
  const accepted = await (except !== undefined && except.length > 0
    ? notifyPhone(push, except)
    : notifyPhone(push));
  if (accepted) {
    log("thread.accepted", { entryId, stage });
  }
  return accepted;
}

type Store = AgentService["db"];

// One flight per collapse ID, including receipts. Keep retries serial without delaying a fresh outcome.
type Flight = number | "removals" | undefined;
const sending = new WeakMap<Store, Set<Flight>>();

async function send(db: Store, id: Flight, work: () => Promise<void>) {
  const active = sending.get(db) ?? new Set<Flight>();
  if (active.has(id)) {
    return;
  }
  sending.set(db, active);
  active.add(id);
  try {
    await work();
  } catch (error) {
    log("agent-service.asks", { ...errorOf(error), ok: false, what: "push" });
  } finally {
    active.delete(id);
  }
}

export function startThreadPushRetries(db: Store, entry?: number) {
  // A tick holds the batch slot. A fresh answer takes only its own slot, even during a slow retry.
  if (entry === undefined) {
    void send(db, "removals", () => sendOwedRemovals(db));
    void send(db, undefined, async () => {
      for (const item of readUnsentThreadPushes(db)) {
        if (Date.parse(item.nextAt) <= clock().getTime()) {
          await sendOutcome(db, item.entryId);
        }
      }
    });
  } else {
    void sendOutcome(db, entry);
  }
}

/** Takes the notifications of what he deleted off his phones: owed with the blanking, sent once that is committed. */
async function sendOwedRemovals(db: Store) {
  const now = clock();
  const due = readOwedRemovals(db).filter(
    (r) => Date.parse(r.nextAt) <= now.getTime()
  );
  if (due.length > 0) {
    const failed = await notifyRemovals(
      due.map((r) => r.pushId),
      notifyPhone
    );
    settleOwedRemovals(db, due, failed, clock());
  }
}

function sendOutcome(db: Store, id: number) {
  return send(db, id, async () => {
    const item = readUnsentThreadPushes(db).find((p) => p.entryId === id);
    const now = clock().getTime();
    if (!item || Date.parse(item.nextAt) > now) {
      return;
    }
    const row = threadEntryOf(db, id);
    const reminder = reminderOfEntry(db, id);
    if (
      !row ||
      isGoneOf(deletionsNow().refs, row) ||
      // He chose Only what I ask after Life wrote it (or an unsolicited worker update landed): the entry stays, nothing rings.
      ((row.kind === "told_now" || item.unsolicited === true) &&
        isOnlyWhatHeAsks()) ||
      // The chance it was for has closed.
      (item.until !== undefined && now >= Date.parse(item.until)) ||
      (reminder &&
        (reminder.answered !== null ||
          reminder.state !== "open" ||
          isRingOver(reminder, clock()))) ||
      now - Date.parse(item.at) >= UNSENT_THREAD_PUSH_FOR_MS
    ) {
      replaceUnsentThreadPush(db, item);
    } else if (entriesHeldByMainTurn(db).has(id)) {
      // Not in his thread yet: left as it is, sent once the turn that answers him is over.
    } else {
      // A soundless one interrupts nothing, so it never waits for a better moment.
      if (item.unsolicited === true && item.isSoundless !== true) {
        const { badUntil } = await ownerMomentNow(clock());
        if (badUntil !== undefined && badUntil > now) {
          replaceUnsentThreadPush(db, item, {
            ...item,
            nextAt: new Date(badUntil).toISOString(),
          });
          return;
        }
      }
      const attempts = item.attempts + 1;
      const nextAt = new Date(
        clock().getTime() + retryBackoffMs(attempts)
      ).toISOString();
      replaceUnsentThreadPush(
        db,
        item,
        (await pushThread(
          item.kind,
          id,
          reminder && reminderPushIdOf(reminder.id),
          // A phone that set this ring itself has rung it.
          reminder && tokensRungFor(id),
          item.isSoundless
        ))
          ? undefined
          : { ...item, attempts, nextAt }
      );
    }
  });
}

export function sendThreadReceipt(db: Store, id: number) {
  return send(db, id, async () => {
    if (
      isEntryOpen(db, id) &&
      !(await pushThread("thread.heard", id)) &&
      isEntryOpen(db, id)
    ) {
      await pushThread("thread.heard", id);
    }
  });
}
