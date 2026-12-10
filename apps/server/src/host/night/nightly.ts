import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { clock, DAY, daysBefore, iso } from "../../core/clock";
import { filesIn } from "../../core/files";
import { holder, isOtherLife } from "../../core/lock";
import { LOG_DIR, log, logDays, recentEvents } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  isCitedOnlyByFrozen,
  latestReading,
} from "../../memory/corrections/status-folds";
import { readObservationsForUnits } from "../../memory/index/memory-reads";
import { readObservationsNewSince } from "../../memory/index/observations-new-since";
import { askItemsOf, matterItemOf } from "../../memory/ledger/icon-picks";
import { pickIcons } from "../../memory/ledger/pick-icons";
import { readLedger } from "../../memory/ledger/read-ledger";
import { closeJunkedMatters } from "../../memory/matters/close-junked-matters";
import { runMatterArrival } from "../../memory/matters/matter-arrival";
import { recordInboxDelivered } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readOpenMattersIndexed } from "../../memory/matters/matter-index-reads";
import { matterSituations } from "../../memory/matters/matter-situations";
import { sweepMatters } from "../../memory/matters/matter-sweep";
import {
  liveMatterBook,
  readMatterBook,
  readMatterRecords,
} from "../../memory/matters/matters";
import { placed } from "../../memory/pages/page-format";
import { forReaders } from "../../memory/pages/status-inputs";
import { pagedNow } from "../../memory/people/closeness";
import { readBirthdaysNear } from "../../memory/people/details";
import { peopleReadsOf } from "../../memory/people/people-reads";
import { readPeople } from "../../memory/people/read-people";
import { doneOf } from "../../memory/reads/read-open-items";
import { screenLine } from "../../memory/reads/screen-blocks";
import { readSourceUse, sourceUseLine } from "../../memory/reads/source-use";
import type { Metered, RunRecorder } from "../../memory/runs/run";
import { metered, trackProcessingSteps } from "../../memory/runs/run";
import type { Run } from "../../memory/runs/run-log";
import { runs, spendLines } from "../../memory/runs/run-log";
import {
  AFTER_NIGHT_HOUR,
  afterNightDue,
  decide,
  FIRST_HOUR,
  isDoneFor,
  isOutOfTries,
  quotaLine,
  readState,
  recordState,
  scheduleAt,
} from "../../memory/runs/schedule";
import { commitMemory } from "../../memory/store/commit-memory";
import {
  locked,
  nightLocked,
  unlockedFor,
} from "../../memory/store/memory-lock";
import { OUT } from "../../memory/store/memory-paths";
import { noteZone } from "../../memory/time/note-zones";
import {
  dayNow,
  dayStart,
  lastDays,
  localTime,
  readZoneHere,
  windowRanges,
} from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { gather } from "../../memory/units/gather";
import {
  enabledSources,
  keptStores,
  quietly,
} from "../../memory/units/sources";
import type { Built } from "../../memory/units/units";
import { hasQuota, isOnline, quota } from "../../models/llm";
import type { Quota } from "../../models/model-call";
import type { Extracted } from "../../records/extracted";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isListed } from "../../records/ledger-entry";
import type { Observation } from "../../records/observation";
import { TOP_AT } from "../../records/unit";
import { checks } from "../../todo-list/backend";
import { lastNeedsYouOf } from "../agents/desk-health";
import { readAgentSection } from "../agents/registered-agents";
import { backup, backupLine } from "../backups/backup";
import { inboxDecisionsNow } from "../cards/inbox";
import { hostObserverReaders } from "../matters/observer-readers";
import { healBridges } from "../messaging/bridges";
import { syncPast } from "../outputs/past-calendar";
import type { Mail } from "../outputs/report";
import {
  alertKeyOf,
  failureReport,
  redCards,
  redReport,
  reportKey,
  sendReport,
  successReport,
} from "../outputs/report";
import { writeSpendingDays } from "../outputs/spending";
import { ARCHIVE_LOOKBACK, openIncidents } from "../processes/archive";
import { snapshot } from "../status/snapshot";
import { backfill } from "./backfill";
import type { ProcessingStepContext } from "./processing-steps";
import {
  isAppointmentsNightOn,
  prepareYearWork,
  runAddOnNightSteps,
  runNightStep,
  runProcessingStep,
  runSpokenConversations,
} from "./processing-steps";

/** The report's Actions: what Life did in the last 24 h and what stops it from acting. Never fails the night: a failure is one more problem. */
async function acted(now: Date, rec: Pick<RunRecorder, "error">) {
  const problems = await checks();
  let actions: readonly LedgerEntry[] = [];
  try {
    actions = readLedger();
  } catch (e) {
    const { message } = e as Error;
    problems.push(`ledger.jsonl: ${message}`);
    rec.error(e, { step: "memory.nightly.actions" });
  }
  return {
    actions: actions.filter(
      (a) => isListed(a) && Date.parse(a.at) >= now.getTime() - DAY
    ),
    problems,
  };
}

/** The report's Done: the matters that ended on `day`, and how. Never fails the night: a failure is logged and the report has none. */
export async function readDoneFor(
  rec: Pick<RunRecorder, "error">,
  day: string
) {
  try {
    const book = await readMatterBook(await readPeople(), dayNow());
    return doneOf(book, day).map(({ how, matter }) => ({
      name: matter.name,
      relation: how,
    }));
  } catch (e) {
    rec.error(e, { step: "memory.nightly.done" });
    return [];
  }
}

/**
 * The report's Checks: his inbox (`inboxDecisionsNow`: no ending check, "is this done?" is load, his word of 16 Nov 2026: a
 * found ending reads probably done where he looks). Never fails the night: a failure is logged and the report has none.
 */
export async function readDecisionsFor(rec: Pick<RunRecorder, "error">) {
  try {
    return await inboxDecisionsNow();
  } catch (e) {
    rec.error(e, { step: "memory.nightly.checks" });
    return [];
  }
}

/** The report's Agents section since the last night, and the night's number of matters that need him (shown beside last night's, read from its `run.end`). Never fails the night: a failure is logged and it has no rows. */
async function readAgentsFor(rec: Pick<RunRecorder, "error">, since: string) {
  try {
    return await readAgentSection(
      since,
      lastNeedsYouOf(await recentEvents(ARCHIVE_LOOKBACK))
    );
  } catch (e) {
    rec.error(e, { step: "memory.nightly.agents" });
    return { needsYou: undefined, rows: [] };
  }
}

/** Yesterday's line on his screens (`screenLine`): one local day of stints. Never fails the night. */
function screenYesterday(day: string, rec: Pick<RunRecorder, "error">) {
  try {
    const y = daysBefore(day, 1);
    const line = screenLine(
      windowRanges({ from: y, to: y }).flatMap(({ from, to }) =>
        enabledSources().flatMap(
          (s) =>
            s.stints?.(from ? new Date(from) : new Date(0), new Date(to)) ?? []
        )
      )
    );
    return line && `Screens yesterday: ${line}`;
  } catch (e) {
    rec.error(e as Error, { step: "memory.nightly.screen" });
    return "";
  }
}

/** The nightly's line on the archive: the incidents that started since `since` (an ISO instant) or are still open. */
export async function archiveLine(since: string) {
  const lines = await recentEvents(ARCHIVE_LOOKBACK);
  const still = new Set(openIncidents(lines).values());
  const kept = new Set(keptStores().map((s) => `archive.${s.name}`));
  const listed = lines
    .filter(
      (e) =>
        e.kind === "run.error" &&
        kept.has(e.step) &&
        (e.at >= since || still.has(e))
    )
    .map(
      (e) =>
        `${e.step.slice("archive.".length)} from ${localTime(e.at)}${still.has(e) ? ", still failing" : ""}: ${String(e.error)}`
    );
  return `Archive: ${listed.length > 0 ? `FAILED: ${listed.join("; ")}` : "no failure"}`;
}

/** Days before today the night screens what the day held: within the seen file's retention. */
const HELD_DAYS = 30;
/** Arrival passes one night runs at most (each up to `MAX_CHUNKS_PER_TICK` chunks). */
const HELD_PASSES = 25;

/**
 * Every incoming message is screened: the night screens what the day's gate held (`group-not-his`, `still-written`)
 * or the watcher never reached, the `HELD_DAYS` days before today, with the same chunks and seen file, so nothing
 * screened is read again. Passes run until nothing is left or a pass leaves as much as before. Per night at any age of
 * the data: those days' units, and only their unscreened messages.
 */
async function screenHeldArrivals(now: Date) {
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
}

async function runNightlyMatterSweep(now: Date) {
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
}

/**
 * Repo map, episodes (who the unknown people are too), extract, pages, index, then one commit "Memory: <date>" and one report email. A failed
 * step stops the run with nothing committed; the next run resumes (every step caches). launchd starts it every 30
 * minutes; unless `force`, a start does nothing before 05:00, once the day is ok, or after 3 failures (schedule.ts), and
 * a failure email goes once no try is left (`isOutOfTries`). Today, before its night, is the watcher's
 * (`publishTodayUnits`): its units, raw, no episodes or facts until the night (his decision, 11 Nov 2026). Then the daily backup, when it is due
 * (`afterNightDue`: the night is done, on this tick or before).
 */
export async function nightly(days: number, force = false) {
  // Another install's watcher runs on this Mac (the move to the app, or a copy's own state): only that install's ticks
  // run (two would each send a report and fight over the Past calendar). Only a hand `--force` runs beside it.
  const live = holder("watch");
  if (!force && isOtherLife(live)) {
    console.log(`another Life runs here (${live?.note}): no tick`);
    return 0;
  }
  // Offline (`isOnline`): the tick runs nothing, so it spends no try and alerts nothing.
  if (!(force || (await isOnline()))) {
    log("offline");
    console.log("offline: no tick");
    return 0;
  }
  const now = clock();
  // Each tick is a fresh process: the place to notice he moved (`readZoneHere`, never a TZ variable). The phone's
  // zone is read before the lock: a network read never holds memory.
  const here = await readZoneHere();
  await locked(() => noteZone(here, now));
  const tick = scheduleAt(now);
  // `force` skips the day's schedule, never the lock: two nights must not write memory/ at once. A hand run never backs up.
  const isNight = force || decide(tick, readState(tick)) === "run";
  let code = 0;
  if (isNight) {
    code =
      (await nightLocked(() => runNight(days, tick, force))) ?? Number(force);
  }
  // The Past calendar follows the episodes each tick, those ending in the last 3 days, and the whole of it after the
  // night (past-calendar.ts); a failure only logs, the next tick tries again.
  await syncPast(
    isNight ? undefined : new Date(now.getTime() - 3 * DAY),
    now
  ).then(
    (r) => r && console.log(JSON.stringify({ past: r })),
    (e) => log("run.error", { ...errorOf(e), step: "past" })
  );
  // The bridges' daily restart (`healBridges`), before the source alert judges them; a failure only logs.
  const night = readState(tick);
  if (!force && afterNightDue(tick, night, readState(tick, "bridges"))) {
    const healed = await healBridges().then(
      () => true,
      (e) => {
        log("run.error", { ...errorOf(e), step: "bridges" });
        return false;
      }
    );
    recordState(tick, healed, "bridges");
  }
  // Every card in red on the status snapshot, the one judge of Life's health: an email when a card's problem is new
  // that day. After the turn, so no run waits on it; a failure only logs.
  try {
    const red = redCards(await snapshot());
    if (red.length > 0) {
      await sendReport(
        red.map((c) => alertKeyOf(c, clock())),
        redReport(clock().toISOString(), red)
      );
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "alert" });
  }
  if (!force && afterNightDue(tick, night, readState(tick, "backup"))) {
    // Recorded even when it throws, so a day never tries more than 3 times.
    let backedUp = 1;
    try {
      backedUp = await backup();
    } finally {
      recordState(tick, backedUp === 0, "backup");
    }
    code = Math.max(code, backedUp);
  }
  // The backfill drains over nights, one twenty-minute turn per tick: only once the day's night is done (`isDoneFor`,
  // never while a failed try waits its turn) and before the daily jobs stop waiting for it (`AFTER_NIGHT_HOUR`), so it never holds
  // memory's lock when the night's first try comes. A failure only logs; the next turn retries it.
  if (
    !force &&
    tick.hour >= FIRST_HOUR &&
    tick.hour < AFTER_NIGHT_HOUR &&
    isDoneFor(tick, night)
  ) {
    await backfill(now).catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "backfill" })
    );
  }
  return code;
}

/** A failure while offline is the network's, not the run's: it spends no try and mails nothing; the next online tick runs it again. */
const isOfflineFailure = async (failure: unknown) =>
  Boolean(failure) && !(await isOnline());

/**
 * Each unit holding his words to Life (its marks: voice, a message to himself, `tell_life`) that an extract run read since `since` (a hand run's too), with the observations citing its
 * lines, or "nothing held": a miss shows the next morning. ponytail: a mark whose unit is never read (said in a note
 * recording, or a unit a code rule drops) is not listed; list marks with no read unit if one goes missing.
 */
export function markedSince(
  built: Built[],
  standing: Map<string, Extracted[]>,
  since: string,
  observations: Observation[]
) {
  // Read on its marked content (its latest extraction): a reading before the mark landed doesn't count.
  const read = (u: Built["unit"]) => {
    const e = latestReading(standing, u.id);
    return !!e && e.unitHash === u.hash && e.at >= since;
  };
  return built.flatMap(({ unit }) => {
    const marked = unit.marked ?? [];
    if (marked.length === 0 || !read(unit)) {
      return [];
    }
    const held = observations.filter((o) => marked.includes(o.source.ref));
    return [
      {
        name: localTime(unit.start),
        relation: `${unit.title} → ${held.length > 0 ? held.map((o) => o.text).join(" · ") : "nothing held"}`,
      },
    ];
  });
}

/**
 * What the night found, from the index: the observations that show and are new since `since` (`newSince`, by
 * `made_run`) and about the night's days from `from` (not a backfilled past), the importance-3 page lines not retired,
 * by their home page (`placed`), the retirements those new observations made, and the marked lines of the night's units.
 */
export async function whatIsNew(since: string, from: string, built: Built[]) {
  const people = await readPeople();
  const reads = peopleReadsOf(people);
  const found = await readObservationsNewSince(reads, { from, since });
  const statusInputs = await forReaders(found.statusInputs);
  const fresh = found.observations.filter(
    (o) => found.isNew.has(o.id) && !isCitedOnlyByFrozen(o, statusInputs)
  );
  const ids = new Set(fresh.map((o) => o.id));
  const { homes } = placed(fresh, people.truth, await pagedNow(people));
  const units = await readObservationsForUnits(reads, {
    unitIds: built.map((b) => b.unit.id),
  });
  return {
    keyObservations: [...homes].flatMap(([home, lines]) =>
      lines.flatMap(({ o }) =>
        o.importance === TOP_AT && !statusInputs.retired.has(o.id)
          ? [{ id: o.id, page: people.names.get(home) ?? home, text: o.text }]
          : []
      )
    ),
    marked: markedSince(
      built,
      units.statusInputs.standing,
      since,
      units.observations
    ),
    observed: fresh.length,
    retired: [...statusInputs.retired.values()].filter(
      (s) => ids.has(s.by) && s.by !== s.observation
    ).length,
  };
}

/**
 * What the model calls of the last 24 h spent, oldest first: a line per run, a processing run's steps each under it (every row,
 * no cap); this night's quota to `now`, the reading just made for the email.
 */
async function spent(rec: Metered, now: Quota | undefined) {
  const since = new Date(rec.now.getTime() - DAY).toISOString();
  const recent: Run[] = [];
  let cursor: string | null = null;
  do {
    // biome-ignore lint/performance/noAwaitInLoops: each page starts where the last ended
    const page = await runs({ cursor: cursor ?? undefined, everyStep: true });
    recent.push(...page.items);
    ({ cursor } = page);
  } while (cursor && (recent.at(-1)?.startedAt ?? "") >= since);
  const id = `memory.nightly/${rec.run}`;
  const use = recent.find((r) => r.id === id)?.use;
  return {
    lines: [
      ...spendLines(recent, since, { id, quota: now }),
      ...sourceUseLine(await readSourceUse(1)),
    ],
    // The night's own spending for its `run.end`: dollars billed and his plans' tokens at list price, apart.
    spending: use && {
      billedUsd: use.billedUsd,
      equivalentUsd: use.equivalentUsd,
      notReported: use.notReported,
      tokens: use.tokens.input + use.tokens.output,
    },
  };
}

/**
 * Deletes what no one reads past an age: each run's model files (`OUT/runs`) and each eval's judge calls (`OUT/evals`) after 30 days, the event log's
 * days after a year (its readers look back weeks; the backups keep 24 months).
 */
export async function dropOld(now: Date) {
  for (const dir of ["runs", "evals"].map((d) => join(OUT, d))) {
    for (const name of await filesIn(dir, "")) {
      const at = statSync(join(dir, name), { throwIfNoEntry: false });
      if (at && at.mtimeMs < now.getTime() - 30 * DAY) {
        rmSync(join(dir, name), { force: true, recursive: true });
      }
    }
  }
  const yearAgo = `${iso(now.getTime() - 365 * DAY).slice(0, 10)}.jsonl`;
  for (const name of await logDays()) {
    if (name < yearAgo) {
      rmSync(join(LOG_DIR, name), { force: true });
    }
  }
}

/** The days of `window` that closed: every one before `today`. */
const closedDays = (window: Window, today: string) => {
  const days: string[] = [];
  for (let d = window.from; d < today; d = daysBefore(d, -1)) {
    days.push(d);
  }
  return days;
};

/** The open matters for Life's icons: from the night's records when they were read, else read again. */
const openMattersForIcons = async (
  people: Parameters<typeof readMatterBook>[0],
  records: Parameters<typeof liveMatterBook>[0] | undefined
) =>
  (records
    ? liveMatterBook(records, dayNow())
    : await readMatterBook(people, dayNow())
  ).filter(isOpenMatter);

export async function runNight(
  days: number,
  tick: ReturnType<typeof scheduleAt>,
  force: boolean
) {
  // Recorded inside the lock (not at `now`, from before it), so a night in progress reads as running.
  const { now } = tick;
  const window = lastDays(now, days);
  const day = window.to;
  const rec = await metered("memory.nightly", { ...window, force });
  // Lines first cited since the last good night (with no night state, the window) are new in this report, a hand run's too.
  const last = readState(tick);
  const since =
    last?.okAt ?? last?.lastAt ?? dayStart(window.from).toISOString();
  const steps = trackProcessingSteps(rec);
  let mail: Mail;
  // The observations the report lists, in the run record: an audit can tell what he was told.
  let listed: string[] = [];
  let needsYou: number | undefined;
  let spending: Awaited<ReturnType<typeof spent>>["spending"];
  let failure: ReturnType<typeof steps.failed> | undefined;
  try {
    const stepCtx: ProcessingStepContext = {
      now,
      window,
    };
    // Who his Contacts name among the senders Life cannot: before the sources are read, so tonight's units and
    // counts already go by them (derived from Contacts; a failure is logged and the people kept still read).
    await runProcessingStep("contact-people", stepCtx);
    // Every source is read once and handed to each step.
    const evidence = await runNightStep(steps, "gather", stepCtx);
    await runNightStep(steps, "units", stepCtx);
    const found = await runNightStep(steps, "episodes", stepCtx);
    const extracted = await runNightStep(steps, "extract", stepCtx);
    // Before anything reads the matters (their icons, situations, the pages and the mail; case night-order): the day's
    // held arrivals screened and every matter swept, the lock let go meanwhile so the watcher keeps today's arrivals.
    steps.at = "matters";
    await unlockedFor(() => runNightlyMatterSweep(now));
    // The matter records are read once for the icons, situations and day records; a failed read is logged and stops none (each reads them itself).
    const people = await readPeople();
    const records = await readMatterRecords(people).catch(
      (e: Error): undefined => {
        log("run.error", { ...errorOf(e), step: "memory.matter-records" });
      }
    );
    stepCtx.people = people;
    stepCtx.records = records;
    // Each open matter's and ask's icon (and a step's line), picked once per text. A failure is logged and never stops the night.
    steps.at = "icons";
    const open = await openMattersForIcons(people, records).catch(
      (e: Error) => {
        log("run.error", { ...errorOf(e), step: "memory.icons" });
        return [];
      }
    );
    const asks = askItemsOf(await readDecisionsFor(rec));
    await pickIcons([...open.map(matterItemOf), ...asks]).catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "memory.icons" })
    );
    // Where each matter stands, the page he opens: redone only for a matter whose steps or records changed.
    steps.at = "matter situations";
    await matterSituations(people, { records }).catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "memory.matter-situations" })
    );
    // Where each project underway stands, read from its matters as they now read; redone only when what it was shown changed.
    await runNightStep(steps, "project-situations", stepCtx);
    // Who is close decides who has a page: judged before the pages and the report's homes.
    // The days the pendant recorded, for coverage (derived; a failure is logged and the last file stands).
    await runProcessingStep("recorded-days", stepCtx);
    const reads = await prepareYearWork(stepCtx, window.from);
    await runNightStep(steps, "closeness", stepCtx);
    const { keyObservations, marked, observed, retired } = await whatIsNew(
      since,
      window.from,
      evidence.built
    );
    const paged = await runNightStep(steps, "pages", stepCtx, {
      rebuild: false,
    });
    // How each person with a page writes, rebuilt per person a week after their last build: a failure is logged and the
    // night goes on.
    await runNightStep(steps, "communication-styles", stepCtx);
    // Derived and rebuilt each night: a failed call is logged and retried, never stops the night.
    await runNightStep(steps, "situations", stepCtx);
    steps.at = "appointments";
    // Only while his calendar takes them: nothing else reads the file.
    if (isAppointmentsNightOn()) {
      await runProcessingStep("appointments", stepCtx);
    }
    // The step add-ons, each off until its add-on, in their night order (personas, then the histories' months not read
    // yet). After the situations, which read the persona already built: a week's heavy rebuild never holds them up.
    await runAddOnNightSteps(steps, stepCtx);
    // The exchange reads not stored yet: a failure is logged and never stops the night.
    if (reads) {
      await runNightStep(steps, "exchange-reads", stepCtx);
    }
    // The long conversations recorded in person: their summaries, and their voice namings while `voiceNaming` is on.
    steps.at = "conversation summaries";
    await runSpokenConversations(now, stepCtx);
    await runNightStep(steps, "index", stepCtx);
    // The days the night closed, each written again only when its evidence changed. A failure is logged and never
    // stops the night.
    const closed = closedDays(window, day);
    if (closed.length > 0) {
      stepCtx.closedDays = closed;
      await runNightStep(steps, "day-records", stepCtx);
    }
    steps.at = "actions";
    const report = await acted(now, rec);
    const archive = await archiveLine(since);
    steps.at = "commit";
    await commitMemory(["memory", "truth"], `Memory: ${day}`);
    steps.at = "spending";
    await writeSpendingDays();
    await dropOld(now);
    const q = await quota();
    const used = await spent(rec, q);
    ({ spending } = used);
    const agents = await readAgentsFor(rec, since);
    ({ needsYou } = agents);
    mail = successReport(day, rec.ms(), {
      acted: report,
      agents: agents.rows,
      archive,
      backup: backupLine(now),
      birthdays: (await readBirthdaysNear(await readPeople(), dayNow())).map(
        (b) => ({ name: b.name, relation: b.text })
      ),
      decisions: await readDecisionsFor(rec),
      done: await readDoneFor(rec, day),
      episodes: found,
      extracted,
      files: evidence.files,
      from: window.from,
      keyObservations,
      marked,
      observed,
      paged,
      quota: hasQuota() ? quotaLine(q) : undefined,
      retired,
      screen: screenYesterday(day, rec),
      spent: used.lines,
    });
    listed = keyObservations.map((f) => f.id);
  } catch (e) {
    failure = steps.failed(e);
    mail = failureReport(
      clock().toISOString(),
      rec.ms(),
      failure.failedAt,
      failure.error
    );
  }
  if (await isOfflineFailure(failure)) {
    await rec.end({ ...failure, offline: true });
    return 1;
  }
  const { attempts } = recordState(tick, !failure);
  await rec.end({
    attempts,
    listed,
    needsYou,
    spending,
    ...(failure ?? { outcome: "ok" }),
  });
  if (!failure || force || isOutOfTries(attempts)) {
    const id = await sendReport(reportKey(rec.run), mail);
    console.log(id ? `report delivered: ${id}` : "report not delivered");
  }
  return failure ? 1 : 0;
}
