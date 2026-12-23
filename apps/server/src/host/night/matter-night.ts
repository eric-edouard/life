import { clock, daysBefore, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { closeJunkedMatters } from "../../memory/matters/close-junked-matters";
import { recordShownWithoutAgents } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { liveMatterBook, readMatterBook } from "../../memory/matters/matters";
import {
  MAX_FAILED_TRIES,
  runMatterArrival,
} from "../../memory/observer/matter-arrival";
import { showEpisodesToMatters } from "../../memory/observer/matter-episodes";
import { sweepMatters } from "../../memory/observer/matter-sweep";
import { lookAtOwnerSteps } from "../../memory/observer/owner-step-look";
import { readPeople } from "../../memory/people/read-people";
import {
  headroomEveryFiveMinutes,
  readHeadroom,
} from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { gather } from "../../memory/units/gather";
import { enabledSources, quietly } from "../../memory/units/sources";
import { hostObserverReaders } from "../matters/observer-readers";

const HELD_DAYS = 30;

const HELD_PASSES = 25;

/**
 * The night's catch-up after days off can be weeks of messages: it stops at the subscription's reserve, read again every
 * five minutes, and with no reading takes `UNREAD_CALLS` a night. What it leaves stays unseen and due.
 */
const UNREAD_CALLS = 4;

export const nightGate = (
  read = headroomEveryFiveMinutes(),
  unreadCalls = UNREAD_CALLS
) => {
  let unread = 0;
  return async (): Promise<boolean> => {
    const headroom = await read();
    if (headroom === "unknown") {
      unread += 1;
    }
    return headroom !== "over" && unread <= unreadCalls;
  };
};

/** The owner step look's groups a night, few enough to leave the passes after it their turn. The rest stays due. */
const OWNER_STEP_GROUPS = 10;

export const ownerStepGate = (read = headroomEveryFiveMinutes()) => {
  const mayStart = nightGate(read);
  let left = OWNER_STEP_GROUPS;
  return async (): Promise<boolean> => {
    left -= 1;
    return left >= 0 && (await mayStart());
  };
};

const screenHeldArrivals = async (
  now: Date,
  mayStart: () => Promise<boolean>,
  { onlyNew, stuckPasses }: { onlyNew: boolean; stuckPasses: number }
) => {
  const today = dayNow(now);
  const people = await readPeople();
  const evidence = await gather(
    { from: daysBefore(today, HELD_DAYS), to: daysBefore(today, 1) },
    people,
    { files: false, log: quietly, voice: false }
  );
  let left = Number.POSITIVE_INFINITY;
  let stuck = 0;
  let hasRead = false;
  for (let pass = 0; pass < HELD_PASSES; pass += 1) {
    const { items } = await runMatterArrival(evidence, people, {
      mayStart,
      night: true,
      now,
      onlyNew,
      readers: hostObserverReaders(now),
    });
    hasRead ||= items < left && left !== Number.POSITIVE_INFINITY;
    stuck = items < left ? 0 : stuck + 1;
    if (items === 0 || stuck === stuckPasses) {
      return hasRead;
    }
    left = items;
  }
  return hasRead;
};

/** Short: an app update waits while a tick runs. */
const REREAD_TURN_MS = 10 * MIN;

/** `mayStart` until `ms` have passed from now. */
export const turnGate = (mayStart: () => Promise<boolean>, ms: number) => {
  const until = clock().getTime() + ms;
  return async () => clock().getTime() < until && (await mayStart());
};

/**
 * A change to his standing instructions makes the last 30 days due again, hours of calls: read a turn a tick once the
 * night is done, never inside it (23 Dec 2026: 3,222 re-reads kept every night from finishing between two restarts).
 * One call a turn with no quota reading. A chunk that keeps failing is given up within the turn: the count of its tries
 * dies with the tick. Whether it read any.
 */
export const rereadHeldArrivals = (now: Date) =>
  screenHeldArrivals(now, turnGate(nightGate(undefined, 1), REREAD_TURN_MS), {
    onlyNew: false,
    stuckPasses: MAX_FAILED_TRIES,
  });

export const runNightlyMatterSweep = async (now: Date) => {
  // First, a bounded share on a gate of its own: held arrivals and the sweep can use up what the reserve leaves.
  await lookAtOwnerSteps({
    mayStart: ownerStepGate(),
    now,
    readers: hostObserverReaders(now),
  }).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "owner-step-look" })
  );
  await screenHeldArrivals(now, nightGate(), {
    onlyNew: true,
    stuckPasses: 1,
  }).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "matter.held" })
  );
  // A matter resting only on mail Mail since moved to junk or trash closes (case junked-mail-closes-matter).
  try {
    const junkMail = enabledSources().find((s) => s.junkMail)?.junkMail;
    if (junkMail) {
      closeJunkedMatters(readOpenMatters(), junkMail.readSkipped, {
        at: now.toISOString(),
      });
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "matter.junked" });
  }
  await sweepMatters({
    // Its own `cap` bounds it when no reading comes.
    mayStart: async () => (await readHeadroom()) !== "over",
    now,
    readers: hostObserverReaders(now),
  }).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "matter.sweep" })
  );
  if (!isOn("agentService")) {
    recordShownWithoutAgents(now);
  }
};

/**
 * Reads the open matters against the episodes of `window`: by day those written or told anew since the last pass, by
 * night all of them, a second look at what one pass missed.
 */
export const showDayToMatters = async (
  window: Window,
  people: Awaited<ReturnType<typeof readPeople>>,
  { isWhole, now }: { isWhole: boolean; now: Date }
) =>
  await showEpisodesToMatters(window, people, {
    isWhole,
    mayStart: nightGate(),
    now,
    readers: hostObserverReaders(now),
  });

export const openMattersForIcons = async (
  people: Parameters<typeof readMatterBook>[0],
  records: Parameters<typeof liveMatterBook>[0] | undefined
) =>
  (records
    ? liveMatterBook(records, dayNow())
    : await readMatterBook(people, dayNow())
  ).filter(isOpenMatter);
