import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { LogKind } from "../../core/log";
import { LOG_DIR, logDays } from "../../core/log";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isGone } from "../../memory/corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../../memory/corrections/hidden-sources";
import { readFetch } from "../../memory/reads/words";
import { linesFromEnd } from "../../memory/runs/run-log";
import { decode, encode, MAX_PAGE, PAGE } from "../../memory/store/page-cursor";
import { dayNow, dayRanges, localTime } from "../../memory/time/zone-store";
import { readSourceEvents } from "../../memory/units/gather";
import { listening, readySources } from "../../memory/units/sources";
import { isoDate, UnitId } from "../../records/fields";
import {
  readCaughtUpStore,
  storeFiles,
} from "../../sources/voice-server/voice-store";
import {
  readConversations,
  turnRef,
} from "../../sources/voice-server/voice-turns";
import type { Act } from "../agents/action-log";
import { readActionLog } from "../agents/action-log";

// Everything this host does, read three ways from what is already kept (plan/2026-12-22-host-activity.md): a day by the
// hour, every line of the log with what Life did on his word, and the words one line is about. Nothing is stored for
// it. The log holds ids and counts alone, so words come only from `readActivityContent`, through the readers that leave out
// what he deleted and hid. His own app on this computer reads it (`GET /status/activity`): no agent and no paired app.

export const LAYERS = ["capture", "memory", "agents", "host"] as const;
export type Layer = (typeof LAYERS)[number];

/** A run's layer, by the first word of its step (`archive.gmail`, `memory.extract`): the host's own upkeep unless named. */
const LAYER_OF_STEP: Record<string, Layer> = {
  "agent-service": "agents",
  archive: "capture",
  "chat-sync": "capture",
  memory: "memory",
  "naming-queue": "memory",
  todo: "capture",
  voice: "capture",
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
  "agent-service.queued": "agents",
  "agent-service.runtime": "agents",
  "agent-service.session_open": "agents",
  "agent-service.session_taken_back": "agents",
  "agent-service.step_recovered": "agents",
  "agent-service.store_step": "agents",
  "agent-service.trust_boundary": "agents",
  "agent-service.turn": "agents",
  "calendar.write": "agents",
  "chat.act": "agents",
  "draft.send": "agents",
  "email.sent": "agents",
  "file.read": "memory",
  "matter.carry": "memory",
  "matter.catch": "memory",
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
  "quota.read": "host",
  "requestForOwner.answered": "agents",
  "requestForOwner.asked": "agents",
  "requestForOwner.draft_edited": "agents",
  "requestForOwner.push_accepted": "agents",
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
    return { ...own, at: own.at ?? time };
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

/**
 * What came in on `ranges`, each by its own instant: a message fetched late, edited or regrouped is never new. An
 * imported export comes in whole the day he drops it in, not on its messages' dates, and reading one parses it all: the
 * import's own run is its line.
 */
async function readItemsIn(ranges: ReturnType<typeof dayRanges>) {
  const hidden = hiddenSourcesNow();
  const { failed, read } = await readSourceEvents(
    ranges,
    unlogged,
    readySources().filter((s) => s.imported !== true)
  );
  const items = read
    .filter(({ s }) => !isSourceHidden(s.name, hidden))
    .flatMap(({ events, s }) =>
      events.map((e) => ({ at: e.at, source: s.name as string }))
    );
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

function readSpokenIn(ranges: ReturnType<typeof dayRanges>) {
  const deleted = deletionsNow();
  return ranges.flatMap(({ from, to }) =>
    readCaughtUpStore((store) =>
      readConversations(store, new Date(from ?? 0))
        .flatMap((c) => c.turns)
        .filter(
          (t) =>
            t.at >= (from ?? "") &&
            t.at < to &&
            !isGone(turnRef(t.jobId, t.turnIndex, t.at), deleted)
        )
        .map((t) => ({ at: t.at, source: "voice" }))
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
    for (const file of (await logDays(dir)).filter(
      (n) =>
        n.slice(0, 10) >= from.slice(0, 10) && n.slice(0, 10) <= to.slice(0, 10)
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

/** An act's event: what kind and when. Its words, and its record's ref (a chat act's holds a phone number), are its content. */
const actEventsOf = (acts: readonly Act[]) => {
  let [instant, n] = [Number.NaN, 0];
  return acts.map(({ act, at }) => {
    n = Date.parse(at) === instant ? n + 1 : 0;
    instant = Date.parse(at);
    return {
      act,
      at,
      id: `act:${n}:${at}`,
      kind: "act",
      layer: "agents" as const,
    };
  });
};

/** What Life did on his word from `until` on, before `before`: whole pages, so none is left between two of the log's. */
function readActsSince(until: string, before: string | undefined) {
  const from = Date.parse(until);
  const acts: Act[] = [];
  let page = readActionLog({ before });
  let isDone = false;
  while (!isDone) {
    acts.push(...page.acts);
    const last = page.acts.at(-1);
    isDone = !(page.more && last && Date.parse(last.at) >= from);
    if (!isDone) {
      page = readActionLog({ before: last?.at });
    }
  }
  return actEventsOf(acts).filter((a) => Date.parse(a.at) >= from);
}

/** Where a page ended: the log file's day, the byte its last line ended at (null: the file is read), and its instant. */
const Position = z.tuple([isoDate, z.int().nullable(), z.string()]);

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

/** The lines a page may read, newest first from where the last one ended, each with where the next page would begin. */
function* readLinesFrom(days: string[], from: Query["cursor"], dir: string) {
  let until = from?.[2] ?? clock().toISOString();
  for (const day of days.slice(0, FILES_A_PAGE)) {
    const stop = from?.[0] === day ? from[1] : null;
    for (const { end, raw } of linesFromEnd(join(dir, `${day}.jsonl`), stop)) {
      const line = lineOf(raw);
      until = line && line.at < until ? line.at : until;
      const rest = end - Buffer.byteLength(raw) - 1;
      const position: z.infer<typeof Position> = [
        day,
        rest > 0 ? rest : null,
        until,
      ];
      yield { id: `${day}:${end}`, line, position, raw };
    }
  }
}

const isAsked = (q: Query, line: Line, raw: string) =>
  (q.id === undefined || raw.includes(JSON.stringify(q.id))) &&
  (q.layer === undefined || q.layer === layerOf(line)) &&
  (q.source === undefined || q.source === line.source);

/** Acts name no source and no unit, and are the agents' layer. */
const isWithActs = (q: Query) =>
  q.id === undefined &&
  q.source === undefined &&
  (q.layer === undefined || q.layer === "agents");

/**
 * Every line of the log, newest first, with what Life did on his word between them. A page holds `limit` lines at most and
 * may hold fewer: read on until `cursor` is null.
 */
export async function readActivityEvents(q: Query, dir = LOG_DIR) {
  const from = q.cursor;
  const days = (await logDays(dir))
    .map((n) => n.slice(0, 10))
    .filter((d) => !from || d < from[0] || (d === from[0] && from[1] !== null));
  const lines: {
    at: string;
    id: string;
    kind: string;
    layer: Layer;
    line: Line;
  }[] = [];
  let position: z.infer<typeof Position> | undefined;
  for (const { id, line, position: next, raw } of readLinesFrom(
    days,
    from,
    dir
  )) {
    position = next;
    if (line && isAsked(q, line, raw)) {
      const { at, kind } = line;
      lines.push({ at, id, kind, layer: layerOf(line), line });
    }
    if (lines.length >= q.limit) {
      break;
    }
  }
  const acts =
    position && isWithActs(q) ? readActsSince(position[2], from?.[2]) : [];
  const isEnd =
    !position || (position[0] === days.at(-1) && position[1] === null);
  return {
    cursor: isEnd ? null : encode(position),
    events: [...lines, ...acts].toSorted(
      (a, b) => Date.parse(b.at) - Date.parse(a.at)
    ),
    observedAt: clock().toISOString(),
  };
}

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const ACT_ID = /^act:(\d+):(.+)$/;

/**
 * The words behind one id an event names: a unit's as they are now (`readFetch`: what he deleted or hid is gone, a page
 * at a time from `fromLine`), or what an act did and which words of his allowed it. Undefined for any other id.
 */
export async function readActivityContent(id: string, fromLine?: number) {
  if (UnitId.safeParse(id).success) {
    return { id, text: await readFetch(id, fromLine) };
  }
  const [, n, at] = ACT_ID.exec(id) ?? [];
  if (at === undefined || Number.isNaN(Date.parse(at))) {
    return undefined;
  }
  // The act's own instant and no other: a page never splits one.
  const act = readActionLog({
    before: new Date(Date.parse(at) + 1).toISOString(),
    limit: 1,
  }).acts.filter((a) => Date.parse(a.at) === Date.parse(at))[Number(n)];
  return act && { ...act, id };
}
