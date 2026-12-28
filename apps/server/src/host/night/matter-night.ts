import { readOpenMeaningWaitsNow } from "../../agent-service-reads/meaning-wait-reads";
import { daysBefore } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { matterOpsOf } from "../../memory/matters/matter-controls";
import { recordShownWithoutAgents } from "../../memory/matters/matter-delivery";
import {
  closeJunkedMatters,
  retryPausedRules,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { liveMatterBook, readMatterBook } from "../../memory/matters/matters";
import { showEpisodesToMatters } from "../../memory/observer/matter-episodes";
import {
  lookAtOwnerSteps,
  runMatterArrival,
  sweepMatters,
} from "../../memory/observer/matter-sweep";
import { readPeople } from "../../memory/people/read-people";
import {
  headroomEveryFiveMinutes,
  readHeadroom,
} from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { gather } from "../../memory/units/gather";
import { enabledSources, quietly } from "../../memory/units/sources";
import { rethrowModelPause } from "../../models/runtime-auth";
import {
  hostObserverReaders,
  meaningFilterMatcherOf,
} from "../matters/observer-readers";

const HELD_DAYS = 30;

const HELD_PASSES = 25;

/**
 * The night's catch-up after days off can be weeks of messages: it stops at the subscription's reserve, read again every
 * five minutes, and with no reading takes `UNREAD_CALLS` a night. What it leaves stays unseen and due.
 */
const UNREAD_CALLS = 4;

export const nightGate = (read = headroomEveryFiveMinutes()) => {
  let unread = 0;
  return async (): Promise<boolean> => {
    const headroom = await read();
    if (headroom === "unknown") {
      unread += 1;
    }
    return headroom !== "over" && unread <= UNREAD_CALLS;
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
  mayStart: () => Promise<boolean>
) => {
  const today = dayNow(now);
  const people = await readPeople();
  const evidence = await gather(
    { from: daysBefore(today, HELD_DAYS), to: daysBefore(today, 1) },
    people,
    { files: false, log: quietly, voice: false }
  );
  let left = Number.POSITIVE_INFINITY;
  for (let pass = 0; pass < HELD_PASSES; pass += 1) {
    const { items } = await runMatterArrival(evidence, people, {
      matchesFilter: meaningFilterMatcherOf(people),
      mayStart,
      meaningWaits: readOpenMeaningWaitsNow(people),
      night: true,
      now,
      readers: hostObserverReaders(now),
    });
    if (items === 0 || items >= left) {
      return;
    }
    left = items;
  }
};

export const runNightlyMatterSweep = async (now: Date) => {
  await retryPausedRules(matterOpsOf());
  // First, a bounded share on a gate of its own: held arrivals and the sweep can use up what the reserve leaves.
  await lookAtOwnerSteps({
    mayStart: ownerStepGate(),
    now,
    readers: hostObserverReaders(now),
  }).catch((e: unknown) => {
    rethrowModelPause(e);
    log("run.error", { ...errorOf(e), step: "owner-step-look" });
  });
  await screenHeldArrivals(now, nightGate()).catch((e: unknown) => {
    rethrowModelPause(e);
    log("run.error", { ...errorOf(e), step: "matter.held" });
  });
  // A matter resting only on mail Mail or Gmail since moved to junk or trash closes (case junked-mail-closes-matter).
  try {
    const junkReaders = enabledSources().flatMap((s) =>
      s.junkMail ? [s.junkMail.readSkipped] : []
    );
    if (junkReaders.length > 0) {
      await closeJunkedMatters(
        readOpenMatters(),
        async (ids) => {
          const skipped = new Set<string>();
          for (const readSkipped of junkReaders) {
            try {
              for (const id of await readSkipped(ids)) {
                skipped.add(id);
              }
            } catch (e) {
              log("run.error", { ...errorOf(e), step: "matter.junked" });
            }
          }
          return skipped;
        },
        { at: now.toISOString() }
      );
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "matter.junked" });
  }
  await sweepMatters({
    // Its own `cap` bounds it when no reading comes.
    mayStart: async () => (await readHeadroom()) !== "over",
    now,
    readers: hostObserverReaders(now),
  }).catch((e: unknown) => {
    rethrowModelPause(e);
    log("run.error", { ...errorOf(e), step: "matter.sweep" });
  });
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
