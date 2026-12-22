import { daysBefore } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { closeJunkedMatters } from "../../memory/matters/close-junked-matters";
import { recordInboxDelivered } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { liveMatterBook, readMatterBook } from "../../memory/matters/matters";
import { runMatterArrival } from "../../memory/observer/matter-arrival";
import { sweepMatters } from "../../memory/observer/matter-sweep";
import { lookAtOwnerSteps } from "../../memory/observer/owner-step-look";
import { readPeople } from "../../memory/people/read-people";
import { readHeadroom } from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import { gather } from "../../memory/units/gather";
import { enabledSources, quietly } from "../../memory/units/sources";
import { hostObserverReaders } from "../matters/observer-readers";

const HELD_DAYS = 30;

const HELD_PASSES = 25;

/**
 * The night's catch-up after days off can be weeks of messages: it stops at the subscription's reserve, read again before
 * each call, and with no reading takes `UNREAD_CALLS` a night. What it leaves stays unseen and due.
 */
const UNREAD_CALLS = 4;

export const nightGate = (read = readHeadroom) => {
  let unread = 0;
  return async (): Promise<boolean> => {
    const headroom = await read();
    if (headroom === "unknown") {
      unread += 1;
    }
    return headroom !== "over" && unread <= UNREAD_CALLS;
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
      mayStart,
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
  const mayStart = nightGate();
  await screenHeldArrivals(now, mayStart).catch((e: unknown) =>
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
  // Last, on the matters as the night leaves them: a step one of them covers opens none.
  await lookAtOwnerSteps({
    mayStart,
    now,
    readers: hostObserverReaders(now),
  }).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "owner-step-look" })
  );
  if (!isOn("agentService")) {
    recordInboxDelivered(now);
  }
};

export const openMattersForIcons = async (
  people: Parameters<typeof readMatterBook>[0],
  records: Parameters<typeof liveMatterBook>[0] | undefined
) =>
  (records
    ? liveMatterBook(records, dayNow())
    : await readMatterBook(people, dayNow())
  ).filter(isOpenMatter);
