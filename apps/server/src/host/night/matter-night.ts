import { daysBefore } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { closeJunkedMatters } from "../../memory/matters/close-junked-matters";
import { runMatterArrival } from "../../memory/matters/matter-arrival";
import { recordInboxDelivered } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMattersIndexed } from "../../memory/matters/matter-index-reads";
import { sweepMatters } from "../../memory/matters/matter-sweep";
import { liveMatterBook, readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { gather } from "../../memory/units/gather";
import { enabledSources, quietly } from "../../memory/units/sources";
import { hostObserverReaders } from "../matters/observer-readers";

const HELD_DAYS = 30;

const HELD_PASSES = 25;

const screenHeldArrivals = async (now: Date) => {
  const today = dayNow(now);
  const people = await readPeople();
  const evidence = await gather(
    { from: daysBefore(today, HELD_DAYS), to: daysBefore(today, 1) },
    people,
    { files: false, log: quietly, voice: false }
  );
  let left = Number.POSITIVE_INFINITY;
  for (let pass = 0; pass < HELD_PASSES; pass += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each pass sees what the last one screened
    const { items } = await runMatterArrival(evidence, people, {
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
  await screenHeldArrivals(now).catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "matter.held" })
  );
  // A matter resting only on mail Mail since moved to junk or trash closes (case junked-mail-closes-matter).
  try {
    const junkMail = enabledSources().find((s) => s.junkMail)?.junkMail;
    if (junkMail) {
      closeJunkedMatters(readOpenMattersIndexed(), junkMail.readSkipped, {
        at: now.toISOString(),
      });
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "matter.junked" });
  }
  await sweepMatters({ now, readers: hostObserverReaders(now) }).catch(
    (e: Error) => log("run.error", { ...errorOf(e), step: "matter.sweep" })
  );
  if (!isOn("desk")) {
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
