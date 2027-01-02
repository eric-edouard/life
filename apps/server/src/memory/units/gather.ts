import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { log } from "../../core/log";
import type { SourceName } from "../../core/source-name";
import type { Unit } from "../../records/unit";
import type { Store } from "../../voice-server/voice-store";
import {
  readCaughtUpStore,
  requireCaughtUp,
  withStore,
} from "../../voice-server/voice-store";
import type { VoiceConversation } from "../../voice-server/voice-turns";
import { readConversations } from "../../voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import type { Truth } from "../identity/read-truth";
import {
  dayStart,
  lastDays,
  localDate,
  readZones,
  windowRanges,
} from "../time/zone-store";
import type { InstantRange, Window } from "../time/zone-time";
import { unitDays } from "../time/zone-time";
import { readEventsOf } from "./build-units";
import { asChatOrNot, describeFiles, hearVoiceNotes } from "./message-files";
import { readFiles, showFiles } from "./read-files";
import {
  readKeptConversations,
  readRawUnits,
  readUnitDays,
  undeleted,
} from "./read-units";
import {
  enabledSources,
  hasReader,
  isStoredOnly,
  kindOf,
  quietly,
  readySources,
  SOURCES,
  safely,
} from "./sources";
import { frozenBuilt, frozenUnits } from "./unit-chapters";
import { applyRules, sourceUnitsOf } from "./unit-rules";
import type { Built, Resolve } from "./units";
import { isFrozen } from "./units";
import { voiceNames, voiceUnitsOf } from "./voice-units";

/**
 * The default look-back of every step: yesterday, plus what a sleeping Mac or a late transcript left behind, and the
 * conversations the voice server regroups a few days later (their new hash needs a new verdict). Files are described
 * (`describeFiles`) only on messages of these days: an older one stays a tag. Today's are described on arrival too.
 */
export const DAYS = 7;
/** The instant from which messages' files are read (`DAYS`): an older one is never read on its own. */
export const filesReadSince = (): Date =>
  dayStart(lastDays(clock(), DAYS).from);

/**
 * The evidence of a window of local days: every source (the voice server,
 * chats, mail, notes, his commits), cut into units with the code rules applied, senders kept unresolved (`resolve` names them in the text only), in time order across channels; also
 * what the later stages need around them. The one reader of the sources for the memory steps: a processing run gathers once
 * and hands it to each step, which reads the days of its units. The recent messages' new files are read first
 * (`describeFiles`; the watcher's reads leave them, described on arrival), so a unit's hash moves once when its file
 * is described; an older window (a backfill) keeps its files as tags. A repo's units are never extracted nor read for people (extract skips them; the episodes step caps
 * their importance at 1).
 */
export async function gather(
  window: Window,
  { resolve, truth }: { resolve: Resolve; truth: Truth },
  options: {
    engine?: Engine;
    /** `false`: no files described here (an older window keeps them as tags; the watcher describes today's after its publish). */
    files?: false;
    /** How each source read is logged: `safely` every read (a processing run's), `quietly` only a failure (the watcher's). */
    log?: typeof safely;
    /** `false`: the voice server is not read (the watcher writes the voice units; a historical month has none). */
    voice?: false;
  } = {}
) {
  const at = clock();
  const ranges = windowRanges(window, readZones());
  const firstFrom = ranges[0]?.from;
  const since =
    typeof firstFrom === "string" && firstFrom !== ""
      ? new Date(firstFrom)
      : dayStart(window.from);
  const { failed, read } = await readSourceEvents(ranges, options.log);
  // The voice units come from the watcher's store, cut first as the registry lists it (a chapter unit as stored); every
  // other source's from its events, in the registry's order. Only the sources he turned on that can be read now; the others' units are kept.
  const sources = readySources().filter(
    (s) => !isStoredOnly(s) && (options.voice !== false || s.kind !== "voice")
  );
  const skipped = enabledSources().filter(
    (s) => !(isStoredOnly(s) || sources.includes(s))
  );
  for (const s of options.log === quietly ? [] : skipped) {
    log("source.read", { ok: true, skipped: s.missing?.(), source: s.name });
  }
  // The voice units the watcher writes, composed the same way (`voiceUnits`).
  let chapters: Unit[] = [];
  let voice: Built[] = [];
  const voiceSource = sources.find((s) => s.kind === "voice");
  const voiceConversations = voiceSource
    ? await safely(
        voiceSource.name,
        () =>
          withStore(async (store) => {
            const v = await voiceUnits(store, since, truth);
            ({ chapters } = v);
            voice = v.built;
            return v.conversations;
          }),
        failed
      )
    : [];
  // The recent messages' files are described, then every message's shown; only a chat's audio is heard.
  const recent = filesReadSince().toISOString();
  const readable = read.flatMap(({ events, s }) =>
    events.map((e) => asChatOrNot(e, s.kind === "chat"))
  );
  const files =
    options.files === false
      ? undefined
      : await describeFiles(
          readable.filter((e) => e.at >= recent),
          { engine: options.engine }
        );
  const known = readFiles();
  const shown = read.map(({ events, s }) => ({
    events: showFiles(events, known),
    s,
  }));
  const stored = new Set(
    enabledSources()
      .filter(isStoredOnly)
      .map((s) => s.name)
  );
  const deletions = deletionsNow();
  const built = [
    ...(stored.size ? readUnitDays(unitDays(window)) : [])
      .filter((u) => stored.has(u.source))
      .map(frozenBuilt),
    ...chapters.map(frozenBuilt),
    ...applyRules(voice, readKeptConversations()),
    ...sourceUnitsOf(
      shown.flatMap(({ events }) => events),
      resolve
    ),
  ]
    // A unit he deleted whole is never built again: its source still has its words, and a deletion names the unit alone.
    .filter(
      (b) =>
        b.unit.date >= window.from &&
        b.unit.date <= window.to &&
        !isGone(b.unit.id, deletions)
    )
    .toSorted((a, b) => a.unit.start.localeCompare(b.unit.start));
  // By source, what this gather read (a source it did not read has no key: its units stay as they were).
  const counts: Partial<Record<SourceName, number>> = {};
  if (voiceSource) {
    counts[voiceSource.name] = voiceConversations.length;
  }
  for (const { events, s } of shown) {
    counts[s.name] = events.length;
  }
  return {
    /** When its reading started: a deletion since may have taken some of its words (`refuseIfDeletedSince`). */
    at,
    built,
    conversations: voiceConversations,
    engine: options.engine,
    events: shown.flatMap(({ events }) => events),
    failed,
    /** The raw events that carry files: the watcher describes today's on arrival (`describeFilesOnArrival`). */
    fileEvents: readable.filter((e) => (e.files?.length ?? 0) > 0),
    /** `files.jsonl` as the lines above were shown with it: the arrival reader's one snapshot of what waits for a file. */
    fileLines: known,
    files,
    read: counts,
    /** Sources he turned on that can't be read now: their units stay as they were. */
    skipped: (options.voice === false
      ? SOURCES.filter((s) => !(isStoredOnly(s) || sources.includes(s)))
      : skipped
    ).map((s) => s.name),
    truth,
    window,
  };
}
export type Evidence = Awaited<ReturnType<typeof gather>>;

/**
 * Every readable source's events but the voice server's, inside the time ranges, in the registry's order, each read through
 * `guard`: `safely` logs every read (a processing run's), `quietly` only a failure (the watcher's, every few minutes). A source
 * that throws is named in `failed` and gives no rows.
 */
export async function readSourceEvents(
  ranges: InstantRange[],
  guard: typeof safely = safely,
  sources = readySources()
) {
  const failed: string[] = [];
  const read = await Promise.all(
    sources.filter(hasReader).map(async (s) => ({
      events: await guard(
        s.name,
        () =>
          ranges.flatMap(({ from, to }) =>
            readEventsOf(s, new Date(from ?? 0), new Date(to))
          ),
        failed
      ),
      s,
    }))
  );
  return { failed, read };
}

/**
 * The chat voice notes of a window heard, no model: the backfill's step and the hand command's (`hear-voice-notes`). Each
 * note is a file of its message, its words kept as a line of memory/files.jsonl (a synchronous append, so no lock).
 */
export async function hearChatVoiceNotes(window: Window) {
  const { read } = await readSourceEvents(windowRanges(window, readZones()));
  const heard = await hearVoiceNotes(
    read.flatMap(({ events, s }) => (s.kind === "chat" ? events : []))
  );
  return heard ?? { read: 0 };
}

/** These conversations' days as units, under `deletions`; one of `chapters` stays as it is. */
const builtOf = (
  conversations: VoiceConversation[],
  chapters: readonly Unit[],
  deletions: Deletions
) =>
  voiceUnitsOf(conversations, new Set(chapters.map((u) => u.key)), deletions);

/** The hash each of these voice units would have, read again under `deletions`; none for one no longer built, or a chapter. */
export const readVoiceHashes = (
  units: readonly Unit[],
  truth: Truth,
  deletions: Deletions
): ReadonlyMap<string, string> =>
  readCaughtUpStore((store) => {
    const ids = [...new Set(units.map((u) => u.key))];
    const read = readConversations(store, { ids }, voiceNames(truth));
    return new Map(
      builtOf(read, units.filter(isFrozen), deletions).map((b) => [
        b.unit.id,
        b.unit.hash,
      ])
    );
  });

/**
 * The voice units from `since` on, composed once for both writers (`gather`, `syncVoiceUnits`): the conversations
 * the voice server has that end at or after it, built into conversation-days; `have`, the stored voice units they replace (of a
 * conversation read, or ending at or after `since`), read from the earliest day either begins; the frozen chapters
 * among them (`frozenUnits`). A conversation-day he deleted is not built, and a conversation whose chapters he deleted stays
 * frozen: neither comes back from its turns.
 */
export async function voiceUnits(store: Store, since: Date, truth: Truth) {
  const conversations = store.transaction(() => {
    requireCaughtUp(store);
    return readConversations(store, since, voiceNames(truth));
  });
  const read = new Set(conversations.map((c) => c.id));
  const from = conversations
    .map((c) => localDate(c.startedAt))
    .reduce((a, b) => (a < b ? a : b), localDate(since.toISOString()));
  const stored = (await readRawUnits(from)).filter(
    (u) =>
      kindOf(u.source) === "voice" &&
      (read.has(u.key) || u.end >= since.toISOString())
  );
  const have = undeleted(stored);
  const chapters = frozenUnits(store, have);
  const deletions = deletionsNow();
  return {
    built: builtOf(conversations, frozenUnits(store, stored), deletions).filter(
      (b) => !isGone(b.unit.id, deletions)
    ),
    chapters,
    conversations,
    have,
  };
}

export { prepareHistoricalZones } from "./historical-zones";
export { rebuildPassages } from "./passage-rebuild";
export { writeRecordedDays } from "./recorded-days-writer";
