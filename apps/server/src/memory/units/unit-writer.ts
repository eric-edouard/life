import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { newestIn, writeJson } from "../../core/files";
import type { PluginSource } from "../../records/plugin-source";
import { PluginSourceKindSchema } from "../../records/plugin-source";
import { Unit } from "../../records/unit";
import type { Store } from "../../voice-server/voice-store";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { loadTruth, TRUTH } from "../identity/read-truth";
import { UNITS, VOICE_TRUTH_STAMP } from "../store/memory-paths";
import { unitDays } from "../time/zone-time";
import type { Evidence } from "./gather";
import { voiceUnits } from "./gather";
import { preparePassages } from "./passage-writer";
import { readRawUnitDays, readUnitDays } from "./read-units";
import { recordPluginSources } from "./record-plugin-source";
import { recordPublication } from "./record-publication";
import {
  isBuiltinSource,
  isStoredOnly,
  kindOf,
  readPluginSources,
  sourceByName,
  sourceOf,
  SOURCES,
} from "./sources";
import { applyRules } from "./unit-rules";
import { isFrozen } from "./units";

/** Publishes the collected window only when every available source finished. */
export async function publishUnits(evidence: Evidence, passages?: () => void) {
  if (evidence.failed.length > 0) {
    throw new Error(`sources failed: ${evidence.failed.join(", ")}`);
  }
  for (const b of evidence.built) {
    Unit.parse(b.unit);
  }
  const publishPassages =
    passages ??
    preparePassages(evidence.events, evidence.window, evidence.skipped);
  publishPassages();
  await writeUnits(
    unitDays(evidence.window),
    evidence.built
      .map((b) => b.unit)
      .filter((u) => !isStoredOnly(sourceOf(u.source))),
    (u) =>
      isStoredOnly(sourceOf(u.source)) ||
      evidence.skipped.includes(u.source) ||
      isFrozen(u)
  );
  // What was read, for whoever asks later whether a day was seen (`coverage.ts`): the days and the sources, no content.
  recordPublication({
    at: clock().toISOString(),
    from: evidence.window.from,
    schemaVersion: 1,
    sources: SOURCES.map((s) => s.name).filter((s) => s in evidence.read),
    to: evidence.window.to,
  });
}

/**
 * Writes memory/units/<date>.jsonl for each of `dates`: that day's units, sorted by start, with the units already there
 * that `keep` keeps (those of a source this write did not read), and every deleted one: none is built again, and its row is
 * what says which conversation a deleted chapter was.
 */
export async function writeUnits(
  dates: string[],
  fresh: Unit[],
  keep: (u: Unit) => boolean = () => false
) {
  const ids = new Set(fresh.map((u) => u.id));
  const deletions = deletionsNow();
  const units = [
    ...fresh,
    ...readRawUnitDays(dates)
      .filter((u) => keep(u) || isGone(u.id, deletions))
      .filter((u) => !ids.has(u.id)),
  ];
  const staged = dates.map((date) => {
    const lines = units
      .filter((u) => u.date === date)
      .sort(
        (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)
      )
      .map((u) => JSON.stringify(Unit.parse(u)));
    return {
      path: join(UNITS, `${date}.jsonl`),
      text: `${lines.join("\n")}\n`,
    };
  });
  const seen = readPluginSources();
  const toRemember = new Map<string, PluginSource>();
  for (const u of fresh) {
    if (isBuiltinSource(u.source) || toRemember.has(u.source)) {
      continue;
    }
    const desc = sourceByName(u.source);
    const kind = PluginSourceKindSchema.safeParse(desc?.kind).data;
    if (!(desc && kind)) {
      continue;
    }
    const last = seen.get(u.source);
    if (!last || last.kind !== kind || last.label !== desc.label) {
      toRemember.set(u.source, {
        at: clock().toISOString(),
        kind,
        label: desc.label,
        name: u.source,
      });
    }
  }
  if (toRemember.size > 0) {
    recordPluginSources([...toRemember.values()]);
  }
  await mkdir(UNITS, { recursive: true });
  try {
    await Promise.all(staged.map((s) => Bun.write(`${s.path}.tmp`, s.text)));
    await Promise.all(staged.map((s) => rename(`${s.path}.tmp`, s.path)));
  } finally {
    await Promise.all(staged.map((s) => rm(`${s.path}.tmp`, { force: true })));
  }
}

/**
 * Makes the voice units in memory/units/ from `since` on the ones the store gives (what the watcher does after a page,
 * `since` where the page touched: `apply`); a chapter unit stays as stored while its conversation is live
 * (`frozenUnits`), and goes with it. A day's file is rewritten only when its voice units differ; other units in it
 * stay. Returns how many units were built, changed and removed, the units written (`written`), and whether a unit went
 * or a code rule dropped or took one back (`hasGoneOrBack`: the observations on it go or come back).
 * ponytail: `gather` (episodes) and this apply the `duplicate` rule within what they read, so a voice unit repeating
 * one from before may flip between the two writers; one writer settles it. A unit id that comes back (a conversation
 * regrouped onto a day it had left) counts as new: its old observations stay gone until the next full rebuild (the
 * night's); compare ids against the index's observations if that day matters.
 */
export async function syncVoiceUnits(store: Store, since: Date) {
  const truthStamp = String(newestIn(TRUTH));
  const { built, chapters, have } = await voiceUnits(
    store,
    since,
    await loadTruth()
  );
  const want = [
    ...chapters,
    ...applyRules(built).map((b) => Unit.parse(b.unit)),
  ];
  const diff = diffUnits(have, want);
  // Every voice unit on those days that this sync did not read stays.
  const read = new Set(have.map((u) => u.id));
  await writeUnits(
    diff.dates,
    want,
    (u) => kindOf(u.source) !== "voice" || !read.has(u.id)
  );
  if (since.getTime() === 0) {
    writeJson(VOICE_TRUTH_STAMP, truthStamp);
  }
  return diff;
}

/**
 * What a writer changes on disk: the units it read there (`have`, only the kind it writes) against those it wants.
 * Returns how many were added, changed and removed, the units written (`written`), the days whose files change (a unit
 * that changed its day leaves the old day's file too), and whether a unit went or a code rule dropped or took one back
 * (`hasGoneOrBack`: the index is rebuilt whole, the observations on it go or come back).
 */
export function diffUnits(have: Unit[], want: Unit[]) {
  const json = (units: Unit[]) =>
    new Map(units.map((u) => [u.id, JSON.stringify(u)]));
  const [had, wants] = [json(have), json(want)];
  const added = want.filter((u) => !had.has(u.id));
  const changed = want.filter(
    (u) => had.has(u.id) && had.get(u.id) !== wants.get(u.id)
  );
  const removed = have.filter((u) => !wants.has(u.id));
  const dates = new Set(
    [...want, ...have]
      .filter((u) => had.get(u.id) !== wants.get(u.id))
      .map((u) => u.date)
  );
  const dropOf = new Map(
    have.map((u) => [u.id, typeof u.drop === "string" && u.drop !== ""])
  );
  return {
    added: added.length,
    changed: changed.length,
    dates: [...dates],
    hasGoneOrBack:
      removed.length > 0 ||
      changed.some(
        (u) =>
          dropOf.get(u.id) !== (typeof u.drop === "string" && u.drop !== "")
      ),
    removed: removed.length,
    written: [...added, ...changed],
  };
}

/** What today's write keeps as it is: the voice units, and those of a source not read now (off, unreadable or failed). */
function keptToday(read: string[], failed: string[]) {
  const fresh = new Set(read.filter((name) => !failed.includes(name)));
  return (u: Unit) => !fresh.has(u.source);
}

/**
 * Writes today's units from every source but the voice server (under the lock), from the evidence of `gather(today, people, {
 * files: false, log: quietly, voice: false })`: no model call; a file sent today is described on arrival by the watcher
 * (`describeFilesOnArrival`), so a later tick writes its unit with the description.
 * Today's file keeps the voice units and those of a source not read; a source that throws is logged by the read and keeps
 * its units. The passages are prepared only when a unit changed.
 * ponytail: reads today from every source every few minutes, a per-source cursor (`incoming`) if that ever costs; the
 * `duplicate` rule sees today only (the night's sees 7 days), the night settles it.
 */
export async function publishTodayUnits(
  evidence: Pick<Evidence, "built" | "events" | "failed" | "read" | "window">
) {
  const day = evidence.window.from;
  const kept = keptToday(Object.keys(evidence.read), evidence.failed);
  const want = evidence.built
    .map((b) => Unit.parse(b.unit))
    .filter((u) => !kept(u));
  const diff = diffUnits(
    readUnitDays([day]).filter((u) => !kept(u)),
    want
  );
  if (diff.dates.length > 0) {
    preparePassages(evidence.events, evidence.window, evidence.failed)();
    await writeUnits([day], want, kept);
  }
  return diff;
}

export { recordToldLife } from "./record-told-life";
