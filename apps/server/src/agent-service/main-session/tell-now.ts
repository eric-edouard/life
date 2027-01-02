import {
  HELD_FOR,
  holdingTurnStart,
} from "../../agent-service-reads/main-turn-hold";
import { toldNowKeys } from "../../agent-service-reads/thread-activity-reads";
import { ownerAsksSince } from "../../agent-service-reads/thread-reads";
import { clock, DAY, daysBefore, iso } from "../../core/clock";
import { log } from "../../core/log";
import { readPreferences } from "../../core/settings";
import type { Prepared } from "../../host/life-thread/first-message";
import {
  readFirstMessageRecords,
  readPreparedFirstMessage,
  rewritePreparedTell,
} from "../../host/life-thread/first-message";
import { cardNotifyNow } from "../../host/owner-requests/owner-request-push";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import {
  effectsOf,
  gateVerdictOf,
  ONLY_ASKED,
} from "../../memory/owner-requests/gate-verdict";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import { readPeople } from "../../memory/people/read-people";
import { dayNow, dayStart } from "../../memory/time/zone-store";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import { insertToldNowEntry } from "../store/thread-notice-writes";
import { oweThreadPush } from "../store/thread-push-queue";
import { startThreadPushRetries } from "./thread-pushes";

// Delivers what the day pass chose to tell him now (docs/glossary.md, "tell now"). The model judged whether it is worth
// it; code holds only the delivery: each record read again, never a ring under Only what I ask, once per state of a
// record, and one push however often the tick or the process restarts.

/** Gate holds that no later tick changes: the entry is written and waits in the chat. */
const WAITS_IN_CHAT = new Set([ONLY_ASKED, "quiet"]);

export async function tellNow({ db }: Pick<AgentService, "db">) {
  const prepared = readPreparedFirstMessage();
  const after = prepared?.tell?.after;
  if (
    prepared?.tell &&
    (after === undefined || clock().getTime() >= Date.parse(after))
  ) {
    await deliver(db, prepared, prepared.tell);
  }
}

async function deliver(
  db: AgentService["db"],
  prepared: Prepared,
  tell: NonNullable<Prepared["tell"]>
) {
  const holds = (now: Date) =>
    (tell.until === null
      ? prepared.day === dayNow(now)
      : now.getTime() < Date.parse(tell.until)) &&
    !hasDeletedSince(new Date(prepared.built));
  const drop = () => {
    rewritePreparedTell(prepared, { tell: null });
  };
  // Dropped unsaid for something newer than the call: the next pass asks again, with it in view.
  const askAgain = () => {
    rewritePreparedTell(prepared, { due: null, tell: null });
  };
  if (!holds(clock())) {
    drop();
    return;
  }
  const people = await readPeople();
  const { things } = await readFirstMessageRecords(people, clock());
  const named = Object.entries(tell.things);
  if (named.some(([ref, was]) => things.get(ref)?.digest !== was)) {
    askAgain();
    return;
  }
  const subjects = named.map(([ref]) => things.get(ref)?.subject ?? {});
  const instructions = subjects.flatMap((c) =>
    requestInstructionsOf(c, clock())
  );
  // A card into a chat he muted or set quiet never rings, told now or not.
  const notifyOf = await cardNotifyNow(clock());
  const isMuted = subjects.some((c) => notifyOf(c.draft) !== "on");
  const { badUntil } = await ownerMomentNow(clock());

  const entry = writing(db, () => {
    const now = clock();
    if (!holds(now)) {
      return "done";
    }
    // An ask since it was chosen may have told him already.
    if (
      ownerAsksSince(db, prepared.built).some((e) => e.at >= prepared.built)
    ) {
      return "again";
    }
    const keys = named.map(([ref, was]) => `${ref}:${was}`).toSorted();
    const told = toldNowKeys(db);
    if (keys.every((k) => told.has(k))) {
      return "done";
    }
    const preferences = readPreferences();
    const v = gateVerdictOf({
      ...(badUntil === undefined ? {} : { badUntil }),
      // A chance that closes after today is not near: a busy moment holds it.
      deadline: tell.until ?? iso(now.getTime() + DAY),
      level: preferences.minInterruptImpact,
      marginHours: preferences.cardDeadlineMarginHours,
      now,
      push: "now",
      ...effectsOf(instructions, new Date(prepared.built)),
    });
    // Checked apart: the gate lets his `interrupt` through at any level, a tell never.
    const isOnlyAsked = preferences.minInterruptImpact === "asked";
    const waits = v.rules.some((r) => WAITS_IN_CHAT.has(r));
    if (v.verdict === "hold" && !(isOnlyAsked || isMuted || waits)) {
      return { after: v.until };
    }
    // The main session is answering him: it waits for the end of that turn, unless its chance would close first.
    if (
      holdingTurnStart(db, now) !== null &&
      (tell.until === null || Date.parse(tell.until) - now.getTime() > HELD_FOR)
    ) {
      return "waits";
    }
    const at = now.toISOString();
    const id = insertToldNowEntry(db, {
      answer: tell.message,
      at,
      key: `told:${keys.join("+")}`,
      refs: named.map(([ref]) => ref),
    });
    // Whether another level would have rung it: what Settings' "Yesterday" shows.
    const wouldRing =
      !isMuted &&
      ((v.verdict === "deliver" && !v.silent) || v.rules.includes(ONLY_ASKED));
    const rings = wouldRing && !isOnlyAsked;
    if (rings) {
      // A chance with no hour is still not told a day late: the push ends with the day it was chosen on.
      const last =
        tell.until ?? dayStart(daysBefore(prepared.day, -1)).toISOString();
      oweThreadPush(db, "thread.answered", id, now, last);
    }
    log("agent-service.tell_now", {
      entryId: id,
      rings,
      rules: isMuted ? [...v.rules, "chat muted"] : v.rules,
      wouldRing,
    });
    return rings ? id : "done";
  });
  if (entry === "waits") {
    return;
  }
  if (typeof entry === "object") {
    rewritePreparedTell(prepared, { tell: { ...tell, after: entry.after } });
    return;
  }
  if (entry === "again") {
    askAgain();
    return;
  }
  drop();
  if (entry !== "done") {
    // Not waited for: a slow push never holds the tick.
    startThreadPushRetries(db, entry);
  }
}
