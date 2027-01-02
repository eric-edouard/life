import { z } from "zod";

import { clock, DAY, daysBefore, iso } from "../../core/clock";
import { log } from "../../core/log";
import { isOn } from "../../core/outputs";
import { permissionsHelperPath } from "../../core/platform";
import { execOk } from "../../core/proc";
import { redact } from "../../core/redact";
import { refuseOutwardInCopy } from "../../core/replay";
import { settings } from "../../core/settings";
import type { Draft } from "../../memory/appointments/calendar-events";
import { heldOf, reconcile } from "../../memory/appointments/calendar-events";
import {
  SCREEN_OF,
  described,
  isBeforeScreenWindow,
  readPastEvents,
  screenWindowStart,
  wantedScreen,
} from "../../memory/reads/memory-holdings";
import { dayNow } from "../../memory/time/zone-store";
import { enabledSources } from "../../memory/units/sources";
import { googleCalendar } from "./google-calendar";

// The Past calendar's writes: what `memory/reads/past-events.ts` says it should hold, brought into the `past` setting's calendar,
// a Google one through `gog` (`google-calendar.ts`, with its account) or an Apple one through the app's EventKit tool.
// Life's events are found by their private properties (episode id, hash). Held timed bounds can resolve a historical
// fold. Each nightly tick runs it after its turn.

/** One of Life's events in his Apple calendar, as the EventKit tool lists it. */
const Row = z.object({
  episode: z.string(),
  from: z.iso.datetime().optional(),
  hash: z.string(),
  id: z.string(),
  to: z.iso.datetime().optional(),
});
const rowsOf = (rows: z.infer<typeof Row>[]) =>
  rows.map(({ episode, from, hash, id, to }) => ({
    hash,
    id,
    of: episode,
    published:
      from !== undefined &&
      from !== "" &&
      to !== undefined &&
      to !== "" &&
      from < to
        ? { from, to }
        : undefined,
  }));

/** A Past event: never busy (it is the past). */
const fields = (d: Draft, description: string, location: string | null) => ({
  ...d,
  busy: false,
  description,
  location,
});

/** The Past calendar through `gog`: what it holds of Life's (events with a hash, by episode), and its writes. */
function pastCalendar(calendar: string, account: string) {
  const cal = googleCalendar(calendar, account);
  const props = (d: Draft) => ({ lifeEpisode: d.of, lifeHash: d.hash });
  return {
    async held(from: string, until: string) {
      // Every event Life writes has a hash; one with no episode (an older Life's) is never wanted, so it goes. An
      // event of another of Life's outputs (`lifeOutput`, the appointments) in the same calendar is never touched.
      return (await cal.list(from, until)).flatMap((e) =>
        e.props.lifeHash === undefined || e.props.lifeOutput !== undefined
          ? []
          : [
              {
                allDay: e.allDay,
                hash: e.props.lifeHash,
                id: e.id,
                of: e.props.lifeEpisode ?? "",
                published: e.published,
              },
            ]
      );
    },
    remove: (id: string) => cal.remove(id),
    async rewrite(
      id: string,
      d: Draft,
      description: string,
      location: string | null
    ) {
      await cal.update(id, fields(d, description, location), props(d));
      return id;
    },
    async write(d: Draft, description: string, location: string | null) {
      return await cal.create(fields(d, description, location), props(d));
    },
  };
}

/**
 * The Past calendar through the app's permissions helper (`permissionsHelperPath`): his Apple calendar, Life's events found by the
 * episode and hash in their URL.
 */
function appleCalendar(calendar: string, tool: string) {
  const run = (args: string[]) =>
    execOk([tool, "calendar", ...args, `--calendar=${calendar}`]);
  return {
    async held(from: string, until: string) {
      return rowsOf(
        z
          .array(Row)
          .parse(
            JSON.parse(
              await run(["held", `--from=${from}`, `--until=${until}`])
            )
          )
      );
    },
    async remove(id: string) {
      await run(["delete", id]);
    },
    /** The EventKit tool has no update: the old event goes and a new one is written. */
    async rewrite(
      id: string,
      d: Draft,
      description: string,
      location: string | null
    ) {
      await this.remove(id);
      return await this.write(d, description, location);
    },
    async write(d: Draft, description: string, location: string | null) {
      const out = await run([
        "create",
        `--summary=${redact(d.summary)}`,
        `--from=${d.from}`,
        `--to=${d.to}`,
        ...(d.allDay ? ["--all-day"] : []),
        `--description=${description}`,
        ...(location !== null && location !== ""
          ? [`--location=${redact(location)}`]
          : []),
        `--episode=${d.of}`,
        `--hash=${d.hash}`,
      ]);
      return z.object({ id: z.string() }).parse(JSON.parse(out)).id;
    },
  };
}

/** Each draft with the description and location it is written with: a screen block's is its own text, an episode's is read (`described`). */
async function* written(fresh: Draft[]) {
  const isScreen = (d: Draft) => d.of.startsWith(SCREEN_OF);
  for (const d of fresh.filter(isScreen)) {
    yield { d, description: d.text, location: null };
  }
  yield* described(fresh.filter((d) => !isScreen(d)));
}

/**
 * Brings the calendar in line with the episodes ending after `since` (the whole calendar without it); null when it is
 * not set up or there is no index yet.
 */
export async function syncPast(since: Date | undefined, now = clock()) {
  const { pastCalendar: past } = settings();
  if (!(past && isOn("pastCalendar"))) {
    return null;
  }
  refuseOutwardInCopy("a write to his calendar");
  // On: an account, else the app's permissions helper.
  let cal: ReturnType<typeof pastCalendar> | ReturnType<typeof appleCalendar>;
  if (past.account !== undefined && past.account !== "") {
    cal = pastCalendar(past.calendar, past.account);
  } else {
    const helper = permissionsHelperPath();
    if (helper === undefined) {
      throw new Error("permissions helper is unavailable");
    }
    cal = appleCalendar(past.calendar, helper);
  }
  const project = await readPastEvents(
    now,
    since ?? new Date("2000-01-01T00:00:00Z")
  );
  if (!project) {
    return null;
  }
  // Listed a day earlier than the drafts: an event ending in that day whose episode is live is left as it is.
  // ponytail: an episode read again with its end moved over a day (back, or forward from an event ended before the
  // listing) keeps its old copy until the night's whole sync.
  // Screen blocks (`memory/reads/screen-blocks.ts`) are read for the last 3 local days only: older ones are kept.
  const screenFrom = screenWindowStart(since, now);
  const screen = enabledSources().some((s) => s.stints)
    ? wantedScreen(screenFrom)
    : [];
  const rows = await cal.held(
    since ? iso(since.getTime() - DAY) : "2000-01-01T00:00:00Z",
    daysBefore(dayNow(now), -2)
  );
  const want = project(rows);
  const { create, remove, update } = reconcile(
    [...want.drafts, ...screen],
    heldOf(rows),
    (of) =>
      of.startsWith(SCREEN_OF)
        ? isBeforeScreenWindow(of, screenFrom)
        : want.kept.has(of)
  );
  for (const e of remove) {
    await cal.remove(e.id);
    log("calendar.write", { episode: e.of, event: e.id, op: "delete" });
  }
  const was = new Map(update.map((u) => [u.d, u.id]));
  for await (const { d, description, location } of written([
    ...create,
    ...update.map((u) => u.d),
  ])) {
    const prior = was.get(d);
    const hasPrior = prior !== undefined && prior !== "";
    const event = hasPrior
      ? await cal.rewrite(prior, d, description, location)
      : await cal.write(d, description, location);
    log("calendar.write", {
      episode: d.of,
      event,
      op: hasPrior ? "update" : "create",
    });
  }
  return {
    events: want.drafts.length + screen.length,
    removed: remove.length,
    written: create.length + update.length,
  };
}
