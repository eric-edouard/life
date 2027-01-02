import { existsSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { z } from "zod";

import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { LAYERS, LIFE_PROCESSES } from "../../core/life-processes";
import type { Layer } from "../../core/life-processes";
import type { LogKind } from "../../core/log";
import { LOG_DIR, logDays, logFileOf } from "../../core/log";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isGone } from "../../memory/corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../../memory/corrections/hidden-sources";
import { readFetch } from "../../memory/lookups/words";
import { linesFromEnd } from "../../memory/runs/run-log";
import { decode, encode, MAX_PAGE, PAGE } from "../../memory/store/page-cursor";
import { dayNow, dayRanges, localTime } from "../../memory/time/zone-store";
import { readSourceEvents } from "../../memory/units/gather";
import { listening, readySources } from "../../memory/units/sources";
import { isoDateTime, UnitId } from "../../records/fields";
import { readCaughtUpStore, storeFiles } from "../../voice-server/voice-store";
import { turnRef, turnsBegun } from "../../voice-server/voice-turns";
import type { Act } from "../agents/action-log";
import { readActionLog } from "../agents/action-log";

// Everything this host does, read three ways from what is already kept (plan/2026-12-22-host-activity.md): a day by the
// hour, every line of the log with what Life did on his word, and the words one line is about. Nothing is stored for
// it. The log holds ids and counts alone, so words come only from `readActivityContent`, through the readers that leave out
// what he deleted and hid. Raw `/status/activity*` stays local on `LOCAL_PORT`; the worded overview routes
// (`/status/overview/activity`, `/status/overview/words`) also reach his paired Mac app (`host/http/mac-overview-routes.ts`),
// never an agent, phone or ordinary paired app.

/** A run's layer, by the first word of its step (`archive.gmail`, `memory.extract`): its process's, else one named here, else the host's own upkeep. */
const LAYER_OF_STEP: Record<string, Layer> = {
  ...Object.fromEntries(LIFE_PROCESSES.map((p) => [p.name, p.layer])),
  "naming-queue": "memory",
  todo: "capture",
};

/** The layer of each kind of line; `run`: its step says (`LAYER_OF_STEP`). A new kind does not compile until it has one. */
const LAYER_OF_KIND: Record<LogKind, Layer | "run"> = {
  "agent-service.arrivals": "agents",
  "agent-service.asks": "agents",
  "agent-service.change": "agents",
  "agent-service.close_deferred": "agents",
  "agent-service.fold": "agents",
  "agent-service.gate": "agents",
  "agent-service.hand_out": "agents",
  "agent-service.intention": "agents",
  "agent-service.move": "agents",
  "agent-service.net": "agents",
  "agent-service.project-git-init": "agents",
  "agent-service.queued": "agents",
  "agent-service.reminder": "agents",
  "agent-service.runtime": "agents",
  "agent-service.session_open": "agents",
  "agent-service.session_taken_back": "agents",
  "agent-service.step_recovered": "agents",
  "agent-service.store_step": "agents",
  "agent-service.tell_now": "agents",
  "agent-service.trust_boundary": "agents",
  "agent-service.turn": "agents",
  "backup.staging-cleanup-failed": "host",
  "browser-turn.step": "host",
  "calendar.write": "agents",
  "call-sound.spool.failed": "host",
  "call-sound.spool.retired": "host",
  "chat.act": "agents",
  "draft.send": "agents",
  "email.sent": "agents",
  "file.read": "memory",
  "matter.carry": "memory",
  "matter.catch": "memory",
  "mac-link.relay_changed": "host",
  "matter.icons": "memory",
  "matter.stale_write": "memory",
  "matter.sweep": "memory",
  "matter.wait_matched": "memory",
  "matter.written": "memory",
  "mcp.call": "agents",
  "memory.deleted": "memory",
  "memory.units": "memory",
  "model.local": "memory",
  "model.retry": "memory",
  "model.run": "memory",
  offline: "host",
  "paused_imports.offer": "capture",
  "perf.heap": "host",
  "perf.span": "host",
  "photos.describe": "memory",
  "live-voice.context-read-error": "host",
  "live-voice.detached": "host",
  "live-voice.interrupted": "host",
  "live-voice.ended": "host",
  "live-voice.resumed": "host",
  "live-voice.exchange-not-kept": "host",
  "live-voice.hidden-unreadable": "host",
  "live-voice.news-error": "host",
  "live-voice.people-unread": "host",
  "live-voice.plugins-converted": "host",
  "live-voice.provider-lost": "host",
  "live-voice.session-error": "host",
  "live-voice.spent": "host",
  "live-voice.start-failed": "host",
  "live-voice.timing": "host",
  "plugins.event-error": "host",
  "plugins.host-reply-error": "host",
  "plugins.skip": "host",
  "plugins.stdin-write-error": "host",
  "quota.read": "host",
  "requestForOwner.answered": "agents",
  "requestForOwner.asked": "agents",
  "requestForOwner.draft_edited": "agents",
  "requestForOwner.push_accepted": "agents",
  "requestForOwner.scheduled": "agents",
  "requestForOwner.unscheduled": "agents",
  "requestForOwner.withdrawn": "agents",
  "resource.sample": "host",
  "run.end": "run",
  "run.entered": "run",
  "run.error": "run",
  "run.start": "run",
  "settings.agent_selection_converted": "host",
  "source.read": "capture",
  "spoken.direct": "agents",
  "spoken.dropped": "agents",
  "spoken.wake": "agents",
  "sync.pull": "capture",
  "thread.accepted": "agents",
  "trigger.missed": "host",
  "unlock.try": "host",
  "voice.write": "capture",
  "watch.exact_alerts": "host",
  "windows.never-sleep.restore-failed": "host",
};

type Line = Record<string, unknown> & { at: string; kind: string };

/** A line's layer; a kind since retired, still in an older file, is the host's. */
export const layerOf = (
  line: Pick<Line, "kind"> & { step?: unknown }
): Layer => {
  const layer = (LAYER_OF_KIND as Record<string, Layer | "run" | undefined>)[
    line.kind
  ];
  if (layer !== "run") {
    return layer ?? "host";
  }
  const step = typeof line.step === "string" ? line.step.split(".")[0] : "";
  return LAYER_OF_STEP[step ?? ""] ?? "host";
};

const isFailure = (line: Line) => line.level === "error";

/** A line of the log as written (`core/log.ts`): `msg` repeats the kind, `category` is the logger's. */
const StoredLine = z.looseObject({
  at: z.string().optional(),
  kind: z.string(),
  time: z.string(),
});

/** One raw line as an event reads it: its instant and kind, then its own fields. None when it does not parse. */
const lineOf = (raw: string): Line | undefined => {
  try {
    const {
      category: _c,
      msg: _m,
      time,
      ...own
    } = StoredLine.parse(JSON.parse(raw));
    const at = own.at ?? time;
    return Number.isNaN(Date.parse(at)) ? undefined : { ...own, at };
  } catch {
    return undefined;
  }
};

/** An hour on his clock where he was then: `2026-12-22 14`. */
const hourOf = (at: string) => localTime(at).slice(0, 13);

// ── a day, by the hour ────────────────────────────────────────────────────────────────────────────────────────────────

/** A source's read that failed is in the answer (`unreadable`), never the log: a screen's refresh would fill the log it shows. */
const unlogged = async <T>(
  source: string,
  read: () => Promise<T[]> | T[],
  failed: string[]
): Promise<T[]> => {
  try {
    return await read();
  } catch {
    failed.push(source);
    return [];
  }
};

/** One thing that came in. `until` and `of`: when it ended and its conversation or device, for what is said by time. */
interface Item {
  at: string;
  of?: string | undefined;
  source: string;
  until?: string | undefined;
}

/**
 * What came in on `ranges`, each by its own instant: a message fetched late, edited or regrouped is never new. An
 * imported export comes in whole the day he drops it in, not on its messages' dates, and reading one parses it all: the
 * import's own run is its line.
 */
export async function readItemsIn(ranges: ReturnType<typeof dayRanges>) {
  const hidden = hiddenSourcesNow();
  const failed: string[] = [];
  const items: Item[] = [];
  for (const source of readySources().filter(
    (s) => s.imported !== true && !isSourceHidden(s.name, hidden)
  )) {
    // One source at a time, the phone's requests let in between: each read holds the process until it is done.
    await setImmediate();
    const one = await readSourceEvents(ranges, unlogged, [source]);
    failed.push(...one.failed);
    items.push(
      ...one.read.flatMap(({ events, s }) =>
        events.map((e) => ({
          at: e.at,
          of: e.chat,
          source: s.name,
          until: e.until,
        }))
      )
    );
  }
  if (
    listening() &&
    !isSourceHidden("voice", hidden) &&
    existsSync(storeFiles().file)
  ) {
    try {
      items.push(...readSpokenIn(ranges));
    } catch {
      // A voice store being rebuilt is unreadable for now, never an empty day.
      failed.push("voice");
    }
  }
  return { failed, items };
}

function readSpokenIn(ranges: ReturnType<typeof dayRanges>): Item[] {
  const deleted = deletionsNow();
  return ranges.flatMap(({ from = "", to }) =>
    readCaughtUpStore((store) =>
      turnsBegun(store, from, to)
        .filter(
          (t) =>
            !isGone(t.conversation_id, deleted) &&
            !isGone(turnRef(t.job_id, t.turn_index, t.start_at), deleted)
        )
        .map((t) => ({
          at: t.start_at,
          of: t.conversation_id,
          source: "voice",
          until: t.end_at ?? undefined,
        }))
    )
  );
}

export interface ActivityHour {
  failures: number;
  hour: string;
  /** Messages, turns and other records of a source dated in this hour. */
  items: number;
  layer: Layer;
  /** Log lines. */
  lines: number;
  source?: string;
  /** Units of memory written. */
  units: number;
}

/**
 * One local day by the hour, layer and source: what came in, what memory wrote, how much ran and what failed.
 * `unreadable`: sources that could not be read, so a missing count is never taken for a quiet day.
 */
export async function readActivitySummary(day = dayNow(), dir = LOG_DIR) {
  const ranges = dayRanges(day, day);
  const hours = new Map<string, ActivityHour>();
  const rowOf = (at: string, layer: Layer, source?: string) => {
    const hour = hourOf(at);
    const key = JSON.stringify([hour, layer, source]);
    const row = hours.get(key) ?? {
      failures: 0,
      hour,
      items: 0,
      layer,
      lines: 0,
      ...(source !== undefined && { source }),
      units: 0,
    };
    hours.set(key, row);
    return row;
  };
  const { failed, items } = await readItemsIn(ranges);
  for (const { at, source } of items) {
    rowOf(at, "capture", source).items += 1;
  }
  for (const { from = "", to } of ranges) {
    // `to` is exclusive: midnight UTC belongs to the file before it.
    const last = logFileOf(new Date(Date.parse(to) - 1).toISOString());
    for (const file of (await logDays(dir)).filter(
      (n) => n >= logFileOf(from) && n <= last
    )) {
      for (const { raw } of linesFromEnd(join(dir, file))) {
        const line = lineOf(raw);
        if (!line || line.at < from || line.at >= to) {
          continue;
        }
        const row = rowOf(
          line.at,
          layerOf(line),
          typeof line.source === "string" ? line.source : undefined
        );
        row.lines += 1;
        row.failures += isFailure(line) ? 1 : 0;
        row.units +=
          line.kind === "memory.units" && Array.isArray(line.units)
            ? line.units.length
            : 0;
      }
    }
  }
  return {
    day,
    hours: [...hours.values()].toSorted((a, b) =>
      `${a.hour} ${a.layer} ${a.source ?? ""}`.localeCompare(
        `${b.hour} ${b.layer} ${b.source ?? ""}`
      )
    ),
    observedAt: clock().toISOString(),
    unreadable: failed,
  };
}

// ── every line ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Its record's ref, unreadable (a chat act's holds a phone number): the same act whatever else he deletes at its instant. */
const actIdOf = ({ act, at, ref }: Act) =>
  `act:${digest("sha256", `${act} ${ref}`, 16)}:${at}`;

/** Where the next page begins: before this instant for acts, and in this day's log file before this byte (null: it is read). */
const Position = z.tuple([isoDateTime, z.string(), z.int().nullable()]);

/** The log files one page may read: a rare filter comes back short with a `cursor`, never by reading a year. */
const FILES_A_PAGE = 2;

export const ActivityQuery = z
  .object({
    cursor: z
      .string()
      .transform((c, ctx) => {
        try {
          return decode(c, Position);
        } catch {
          ctx.addIssue("bad cursor: start again without one");
          return z.NEVER;
        }
      })
      .optional(),
    /** An id a line names (a unit, a matter, a run): the lines that hold it. */
    id: z.string().min(1).max(200).optional(),
    layer: z.enum(LAYERS).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(PAGE),
    source: z.string().min(1).max(100).optional(),
  })
  .strict();

type Query = z.infer<typeof ActivityQuery>;

const isAsked = (q: Query, line: Line, raw: string) =>
  (q.id === undefined || raw.includes(JSON.stringify(q.id))) &&
  (q.layer === undefined || q.layer === layerOf(line)) &&
  (q.source === undefined || q.source === line.source);

/** Acts name no source and no unit, and are the agents' layer. */
const isWithActs = (q: Query) =>
  q.id === undefined &&
  q.source === undefined &&
  (q.layer === undefined || q.layer === "agents");

interface LineEvent {
  at: string;
  id: string;
  kind: string;
  layer: Layer;
  line: Line;
}

/**
 * A page's lines, newest first, none older than `floor` (the oldest act its page of acts reached). `reached`: the instant
 * the log is read back to. `next`: the day and byte to read on from; none once the log is over.
 */
function readLines(q: Query, days: string[], floor: number, dir: string) {
  const lines: LineEvent[] = [];
  let reached = Number.POSITIVE_INFINITY;
  for (const day of days.slice(0, FILES_A_PAGE)) {
    const stop = q.cursor?.[1] === day ? q.cursor[2] : null;
    for (const { end, raw } of linesFromEnd(join(dir, `${day}.jsonl`), stop)) {
      const line = lineOf(raw);
      const at = line ? Date.parse(line.at) : reached;
      if (lines.length >= q.limit || at < floor) {
        const isFull = lines.length >= q.limit;
        return {
          lines,
          next: [day, end] as const,
          reached: isFull ? reached : floor,
        };
      }
      reached = Math.min(reached, at);
      if (line && isAsked(q, line, raw)) {
        const { at: instant, kind } = line;
        lines.push({
          at: instant,
          id: `${day}:${end}`,
          kind,
          layer: layerOf(line),
          line,
        });
      }
    }
  }
  const last = days[FILES_A_PAGE - 1];
  return last === undefined || days.length === FILES_A_PAGE
    ? { lines, next: undefined, reached: Number.NEGATIVE_INFINITY }
    : { lines, next: [last, null] as const, reached: Date.parse(last) };
}

/**
 * Every line of the log, newest first, with what Life did on his word between them. A page holds at most `limit` lines and
 * `limit` acts (and the acts at the last one's instant), and may hold none: read on until `cursor` is null.
 */
export async function readActivityEvents(q: Query, dir = LOG_DIR) {
  const [before, day, byte] = q.cursor ?? [];
  const days = (await logDays(dir))
    .map((n) => n.slice(0, 10))
    .filter(
      (d) => day === undefined || d < day || (d === day && byte !== null)
    );
  const { acts, more } = isWithActs(q)
    ? readActionLog({ before, limit: q.limit })
    : { acts: [], more: false };
  const oldest = acts.at(-1);
  const floor =
    more && oldest ? Date.parse(oldest.at) : Number.NEGATIVE_INFINITY;
  const { lines, next, reached } = readLines(q, days, floor, dir);
  // The acts the log is not read back to yet come with the page that is.
  // Never later than this page began: processes append slightly out of order, and an act shown would come back.
  const from = Math.min(
    before === undefined ? Number.POSITIVE_INFINITY : Date.parse(before),
    Math.max(reached, floor)
  );
  const shown = acts.filter((a) => Date.parse(a.at) >= from);
  const isEnd = !next && !more;
  return {
    cursor: isEnd
      ? null
      : encode([
          new Date(from).toISOString(),
          ...(next ?? [days.at(-1) ?? day ?? "", null]),
        ]),
    events: [
      ...lines,
      ...shown.map((a) => ({
        act: a.act,
        at: a.at,
        id: actIdOf(a),
        kind: "act",
        layer: "agents" as const,
      })),
    ].toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    observedAt: clock().toISOString(),
  };
}

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const ACT_ID = /^act:[0-9a-f]{16}:(.+)$/;

/**
 * The words behind one id an event names: a unit's as they are now (`readFetch`: what he deleted or hid is gone, a page
 * at a time from `fromLine`), or what an act did and which words of his allowed it. Undefined for any other id.
 */
export async function readActivityContent(id: string, fromLine?: number) {
  if (UnitId.safeParse(id).success) {
    return {
      id,
      text: await readFetch(id, fromLine, undefined, undefined, {
        withLifeNames: true,
      }),
    };
  }
  const [, at] = ACT_ID.exec(id) ?? [];
  if (at === undefined || Number.isNaN(Date.parse(at))) {
    return undefined;
  }
  // The act's own instant and no other: a page never splits one.
  const act = readActionLog({
    before: new Date(Date.parse(at) + 1).toISOString(),
    limit: 1,
  }).acts.find((a) => actIdOf(a) === id);
  return act && { ...act, id };
}
