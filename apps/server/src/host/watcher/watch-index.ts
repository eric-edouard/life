import { log } from "../../core/log";
import { readPeople } from "../../memory/people/read-people";
import { hasTruthChanged, reindex } from "../../memory/search/index-writer";
import { locked } from "../../memory/store/memory-lock";
import { dayNow } from "../../memory/time/zone-store";
import { gather } from "../../memory/units/gather";
import { quietly } from "../../memory/units/sources";
import {
  publishTodayUnits,
  syncVoiceUnits,
} from "../../memory/units/unit-writer";
import type { Unit } from "../../records/unit";
import type { Store } from "../../sources/voice-server/voice-store";
import { embedEvery } from "./watch-jobs";

export const earliest = (a: Date | null, b: Date | null) =>
  a && b && b < a ? b : (a ?? b);

export const syncVoiceIndex = async (
  store: Store,
  from: Date | null
): Promise<Date | null> => {
  const due = hasTruthChanged() ? new Date(0) : from;
  const done = await indexLocked(async () =>
    due ? await syncVoiceUnits(store, due) : null
  );
  return done ? null : due;
};

const indexLocked = async <
  T extends { hasGoneOrBack: boolean; written: Unit[] } | null,
>(
  write: () => Promise<T>
) => {
  const done = await locked(async () => {
    const built = await write();
    const changed = await reindex();
    return { built, changed };
  });
  // Which units memory wrote, by source: ids only, and no count of messages (a regrouped or edited one is not new).
  const written = done?.built ? done.built.written : [];
  for (const [source, units] of Map.groupBy(written, (u) => u.source)) {
    log("memory.units", { source, units: units.map((u) => u.id) });
  }
  if (done?.changed) {
    const { built } = done;
    if (built?.written.length && !built.hasGoneOrBack) {
      embedEvery(built.written.map((u) => u.id));
    } else {
      embedEvery();
    }
  }
  return done;
};

export const publishToday = async () => {
  const day = dayNow();
  const people = await readPeople();
  const evidence = await gather({ from: day, to: day }, people, {
    files: false,
    log: quietly,
    voice: false,
  });
  await indexLocked(() => publishTodayUnits(evidence));
  return { evidence, people };
};
