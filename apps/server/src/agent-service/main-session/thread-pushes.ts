import {
  isEntryOpen,
  threadEntryOf,
  threadEntryProgressOf,
} from "../../agent-service-reads/thread-reads";
import { clock, HOUR } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pushIdOf } from "../../core/push-id";
import { WAKE_TOLERANCE_MS } from "../../core/quiet";
import { isGoneOf, spokenAsksOf } from "../../host/owner-requests/life-thread";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { HeyLifePhaseInput } from "../../sources/voice-server/hey-life-state";
import { heyLifeStateOf } from "../../sources/voice-server/hey-life-state";
import {
  notifyHeyLife,
  notifyPhone,
} from "../../sources/voice-server/voice-server-push";
import { presentThreadFailure } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import type { UnsentThreadPush } from "../store/thread-push-queue";
import {
  readUnsentThreadPushes,
  replaceUnsentThreadPush,
  retryBackoffMs,
  UNSENT_THREAD_PUSH_FOR_MS,
} from "../store/thread-push-queue";
import {
  heyLifeThreadEntryOf,
  newerRootThreadEntriesAfterOf,
} from "../store/thread-writes";
import { usageContextOf } from "./main-turn-end";

// The thread's notifications: an opaque id and a kind, never his words (SECURITY.md, "What leaves the Mac"). His phone reads the
// entry itself. One exception, the owner's of 21 Dec 2026: the Hey Life Live Activity of an ask his phone marked gets the
// entry's state with its words (`pushHeyLifeState`), on each change: answering, each step, the outcome.

/**
 * One opaque push ID per thread exchange so APNs replaces the "heard" receipt with the answer or failure
 * on iPhone and Watch (owner decision, 17 Dec 2026: "Replace with answer").
 */
export const threadPushIdOf = (entryId: number): string =>
  pushIdOf(`thread:${entryId}`);

type ThreadPush = UnsentThreadPush["kind"] | "thread.heard";

// Apple accepting the push says nothing about whether the phone displayed it.
async function pushThread(stage: ThreadPush, entryId: number) {
  const pushId = threadPushIdOf(entryId);
  const accepted = await notifyPhone({ kind: stage, pushId });
  if (accepted) {
    log("thread.accepted", { entryId, stage });
  }
  return accepted;
}

type Store = AgentService["db"];

interface HeyLifeEntry {
  answer: string | null;
  ask_key: string | null;
  error: string | null;
  id: number;
  wake_start: string | null;
  words: string | null;
}

/** The phone's own reading of an entry (`HeyLifeAsks.phase(of:)`): its answer's first line, its end, or its latest step. */
function heyLifePhaseInputOf(db: Store, e: HeyLifeEntry): HeyLifePhaseInput {
  const answer = e.answer?.trim();
  if (answer !== undefined && answer !== "") {
    return { answer, entry: e.id, kind: "answered" };
  }
  const presented = presentThreadFailure(e.error, usageContextOf());
  const line = presented?.text.trim();
  if (line !== undefined && line !== "") {
    return {
      canContinue: presented?.canContinue ?? false,
      entry: e.id,
      kind: "entryEnded",
      text: line,
    };
  }
  const progress = threadEntryProgressOf(db, e.id);
  return {
    entry: e.id,
    kind: "answering",
    ...(progress ? { step: `${progress.verb} ${progress.what}` } : {}),
  };
}

/**
 * Entry `id`'s state, pushed to the Live Activity of the root wake it belongs to (`wake_start` or `rootWakeStart`):
 * true once the voice server took it, when no marked wake asked it, or when a newer entry for that same root wake
 * already supersedes it (an older answer never overwrites or remotely ends a newer continuation's Activity). Never throws.
 */
export async function pushHeyLifeState(db: Store, id: number) {
  const e = heyLifeThreadEntryOf(db, id);
  const wakeStart =
    e?.wake_start ??
    (!e || e.ask_key === null
      ? undefined
      : spokenAsksOf([{ askKey: e.ask_key }]).get(e.ask_key)?.rootWakeStart);
  if (!e || wakeStart === undefined) {
    return true;
  }
  const rootMs = Date.parse(wakeStart);
  const newer = newerRootThreadEntriesAfterOf(
    db,
    e.id,
    new Date(Date.parse(e.asked_at) - HOUR).toISOString()
  );
  if (newer.length > 0 && Number.isFinite(rootMs)) {
    const newerSpoken = spokenAsksOf(newer);
    const isSuperseded = newer.some((other) => {
      const otherWake =
        other.wakeStart ??
        (other.askKey === null
          ? undefined
          : newerSpoken.get(other.askKey)?.rootWakeStart);
      return (
        otherWake !== undefined &&
        Math.abs(Date.parse(otherWake) - rootMs) <= WAKE_TOLERANCE_MS
      );
    });
    if (isSuperseded) {
      return true;
    }
  }
  const taken = await notifyHeyLife(
    heyLifeStateOf({
      asked: e.words,
      phase: heyLifePhaseInputOf(db, e),
      wakeStart,
    })
  );
  if (taken) {
    log("thread.accepted", { entryId: id, stage: "heyLife" });
  }
  return taken;
}

// One flight per collapse ID, including receipts. Keep retries serial without delaying a fresh outcome.
const sending = new WeakMap<Store, Set<number | undefined>>();

async function send(
  db: Store,
  id: number | undefined,
  work: () => Promise<void>
) {
  const active = sending.get(db) ?? new Set<number | undefined>();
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

function sendOutcome(db: Store, id: number) {
  return send(db, id, async () => {
    const item = readUnsentThreadPushes(db).find((p) => p.entryId === id);
    const now = clock().getTime();
    if (!item || Date.parse(item.nextAt) > now) {
      return;
    }
    const row = threadEntryOf(db, id);
    if (
      !row ||
      isGoneOf(deletionsNow().refs, row) ||
      now - Date.parse(item.at) >= UNSENT_THREAD_PUSH_FOR_MS
    ) {
      replaceUnsentThreadPush(db, item);
    } else {
      // The activity's final state rides the outcome's retries: every marked wake's ask ends on his Lock Screen too.
      // Each is owed until it went, and a retry sends only what didn't: never his alert twice.
      const shown = await pushHeyLifeState(db, id);
      const alerted =
        item.alerted === true || (await pushThread(item.kind, id));
      const attempts = item.attempts + 1;
      const nextAt = new Date(
        clock().getTime() + retryBackoffMs(attempts)
      ).toISOString();
      replaceUnsentThreadPush(
        db,
        item,
        alerted && shown ? undefined : { ...item, alerted, attempts, nextAt }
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
