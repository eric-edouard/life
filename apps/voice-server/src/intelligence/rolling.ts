// When summaries roll (intelligence.ts makes the runs). One rule: a live conversation grouped
// here, of talk, is due when its words differ from what its last finished roll read
// (`conversations.turns_fp`), or it closed since. However late its words came (held audio, credits
// out, the phone offline), it rolls once they are there, window after window, until they are
// covered; then its fingerprint is kept. A roll that waits (the Mac left) leaves it due, so the next
// drain resumes it; one that failed is tried again after a backoff, at most once an hour. A drain
// looks only at what the change log touched since the last one, and at what was left due. The
// summary shown stays until a newer valid run replaces it. Only the Mac runs a roll (its subscription); nothing here reaches a paid API.

import { setImmediate } from "node:timers/promises";
import type { Db } from "@voice/db";
import { isSettled } from "@voice/db/schema";
import type { MacModel } from "../mac/index";
import type { Nudge } from "../push/index";
import { singleFlight } from "../shared/index";
import type { ConversationPosition, Run } from "../store/index";
import {
  dueConversations,
  fingerprint,
  liveConversationBatch,
  readConversation,
  reportError,
  storeTurnsFingerprint,
  switches,
  touchedSince,
} from "../store/index";
import type { Retries } from "./intelligence";
import { requestRoll } from "./intelligence";

// What a roll reads: about 20 minutes of talk, some 6k tokens.
const WINDOW_CHARS = 24_000;
// Conversations a drain rolls at once. Their calls share the Mac's MAC_SLOTS (mac-socket.ts); this
// only keeps a backlog from starting every run at once. ponytail: fixed.
const AT_ONCE = 3;

// Rolls a conversation window after window, `settled` after each run. True once its words are covered; false while it can't go on (the Mac
// away, a run in flight, one that waits or failed): it stays due.
async function rollWindows(
  db: Db,
  mac: MacModel,
  id: string,
  options: Parameters<typeof requestRoll>[3],
  settled: (run: Run) => Promise<void>
) {
  for (;;) {
    const started = requestRoll(db, mac, id, options);
    if (started === null) {
      return true;
    }
    if (started === "busy") {
      return false;
    }
    // biome-ignore lint/performance/noAwaitInLoops: one window after the other
    const { more, run } = await started.work;
    if (run.state === "waiting" || run.state === "failed") {
      return false;
    }
    await settled(run);
    if (!more) {
      return true;
    }
  }
}

export function rollingVoices(
  db: Db,
  {
    mac,
    nudge = () => Promise.resolve(),
    retries,
    windowChars = WINDOW_CHARS,
  }: {
    mac: MacModel | null;
    nudge?: Nudge;
    // Tests ask again without waiting; the server waits `requestRoll`'s backoff.
    retries?: Retries;
    windowChars?: number;
  }
) {
  // Rolls one conversation until its words are covered, then keeps what it read.
  const once = async (id: string) => {
    const conversation = readConversation(db, id);
    if (!(mac && conversation) || conversation.retiredAt !== null) {
      return;
    }
    const fp = fingerprint(db, id);
    const open = !isSettled(conversation);
    const covered = await rollWindows(
      db,
      mac,
      id,
      { open, retries, windowChars },
      async (run) => {
        if (run.state === "valid") {
          // The phone collects it now.
          await nudge("summary", { conversation: id });
        }
      }
    );
    if (covered) {
      storeTurnsFingerprint(db, id, fp);
    }
  };

  // At most one roll per conversation: a request while one runs makes it roll once more after.
  const roll = singleFlight((id: string) =>
    once(id).catch((error: unknown) => reportError(db, "rolling", error))
  );

  const able = () => mac?.ready() === true;

  // The change log read through (null: nothing read yet, so every conversation is looked at), and
  // the conversations left due (the Mac away, a failed roll's backoff), looked at again each time.
  let cursor: number | null = null;
  const due = new Set<string>();
  // The due conversations whose roll may start now, newest first.
  async function check() {
    const touched = touchedSince(db, cursor);
    const ready: string[] = [];
    const checkIds = (ids: string[]) => {
      const rows = dueConversations(db, ids);
      for (const id of ids) {
        due.delete(id);
      }
      for (const row of rows) {
        due.add(row.id);
        if (!row.later) {
          ready.push(row.id);
        }
      }
    };
    if (touched.ids === null) {
      due.clear();
      let after: ConversationPosition | null = null;
      for (;;) {
        const batch = liveConversationBatch(db, after, 50);
        if (batch.length === 0) {
          break;
        }
        checkIds(batch.map((row) => row.id));
        const last = batch.at(-1);
        if (!last) {
          break;
        }
        after = { at: last.at, row: last.row };
        // biome-ignore lint/performance/noAwaitInLoops: preserve bounded batch/publication order.
        await setImmediate();
      }
    } else {
      const ids = [...new Set([...touched.ids, ...due])];
      for (let i = 0; i < ids.length; i += 50) {
        checkIds(ids.slice(i, i + 50));
        // biome-ignore lint/performance/noAwaitInLoops: preserve bounded batch/publication order.
        await setImmediate();
      }
    }
    cursor = touched.through;
    return ready;
  }

  // Every due conversation, a few at a time, while summaries are on and the Mac is there (it woke, a
  // source was grouped, every 5 minutes). Without it, a drain only updates what is due (`GET /status` counts
  // it). One drain at a time; a call while one runs makes it go round again. ponytail: what is due
  // is worked out every tick even with the Mac away (the change log since the last drain, and what
  // was left due); skip it while away if that pass ever shows in a profile.
  const draining = singleFlight(async () => {
    // Summaries off (switches.ts): nothing is due, and once on, the next drain looks at every
    // conversation again.
    if (!switches().ai) {
      cursor = null;
      due.clear();
      return;
    }
    const ready = await check();
    for (let i = 0; i < ready.length && able(); i += AT_ONCE) {
      // biome-ignore lint/performance/noAwaitInLoops: a few conversations at a time
      await Promise.all(ready.slice(i, i + AT_ONCE).map((id) => roll(id)));
    }
  });
  const drain = (): Promise<void> =>
    draining().catch((error: unknown) => reportError(db, "rolling", error));

  return {
    drain,
    // The conversations whose read is due or waits, as the last drain found them.
    due: () => [...due],
    // Tests: resolves once nothing rolls.
    idle: () => Promise.all([roll.idle(), draining.idle()]),
  };
}
export type Rolling = ReturnType<typeof rollingVoices>;
