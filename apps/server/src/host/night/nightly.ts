import { rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY, daysBefore, iso, SECOND } from "../../core/clock";
import { filesIn } from "../../core/files";
import { holder, isOtherLife } from "../../core/lock";
import { LOG_DIR, log, logDays, recentEvents } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings } from "../../core/settings";
import { readLedger } from "../../memory/ledger/read-ledger";
import { doneOf } from "../../memory/lookups/read-open-items";
import { convertInstructionsAtStart } from "../../memory/matters/convert-instructions-v2";
import { readMatterBook } from "../../memory/matters/matters";
import { readBirthdaysNear } from "../../memory/people/details";
import { readPeople } from "../../memory/people/read-people";
import {
  readSourceUse,
  screenLine,
  sourceUseLine,
} from "../../memory/reads/memory-holdings";
import type { Metered, RunRecorder } from "../../memory/runs/run";
import { ended, metered, trackProcessingSteps } from "../../memory/runs/run";
import type { Run } from "../../memory/runs/run-log";
import { runs, spendLines } from "../../memory/runs/run-log";
import {
  afterNightDue,
  decide,
  FIRST_HOUR,
  isOutOfTries,
  quotaLine,
  spareQuota,
  readHeadroom,
  readState,
  recordNightlyDelivery,
  recordState,
  scheduleAt,
} from "../../memory/runs/schedule";
import {
  commitMemory,
  isLocked,
  locked,
  nightLocked,
} from "../../memory/store/memory-lock";
import { OUT } from "../../memory/store/memory-paths";
import { noteZone } from "../../memory/time/note-zones";
import {
  dayNow,
  dayStart,
  lastDays,
  localTime,
  readZoneHere,
  readZones,
  windowRanges,
} from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { enabledSources, keptStores } from "../../memory/units/sources";
import type { Quota } from "../../models/contract/model-call";
import {
  hasQuota,
  isModelProviderReachable,
  quota,
  readEngine,
} from "../../models/llm";
import {
  isModelPaused,
  isMemoryModelPaused,
  installCodex,
} from "../../models/runtime-auth";
import { notifyPluginEvent } from "../../plugins/loader";
import type { LedgerEntry } from "../../records/ledger-entry";
import {
  clearDirtyPhotoDaysIfUnchanged,
  readDirtyPhotoDayGenerations,
} from "../../sources/photos/photos-satellite";
import { checks } from "../../todo-list/backend";
import { lastNeedsYouOf } from "../agents/agent-service-health";
import { readAgentSection } from "../agents/registered-agents";
import { backup, backupLine } from "../backups/backup";
import { isMoveInProgress, isMoveParked } from "../backups/move-lease";
import { healBridges } from "../bridges/bridges";
import { recordRedCards } from "../health/broken-setup";
import { isCrashLoopCard } from "../health/crash-card";
import { supervisedJob } from "../health/job-status";
import { writeSpendingDays } from "../health/spending";
import { isUpdateChecksAllowed } from "../health/update-checks-policy";
import { syncPast } from "../outputs/past-calendar";
import type { Mail } from "../outputs/report";
import {
  alertKeyOf,
  failureReport,
  keepReport,
  markTold,
  pastCards,
  pastReport,
  redCards,
  reportKey,
  sendReport,
  successReport,
  unsent,
} from "../outputs/report";
import { ARCHIVE_LOOKBACK, openIncidents } from "../processes/archive";
import { snapshot } from "../status/snapshot";
import { backfill } from "./backfill";
import {
  listedActionsForNight,
  readRequestsForNightReport,
} from "./night-reads";
import type { NightOutcome } from "./processing-steps";
import { runDayProcessing, runNightProcessing } from "./processing-steps";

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
    actions: listedActionsForNight(actions, now),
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
      windowRanges({ from: y, to: y }, readZones()).flatMap(({ from, to }) =>
        enabledSources().flatMap(
          (s) =>
            s.stints?.(from ? new Date(from) : new Date(0), new Date(to)) ?? []
        )
      )
    );
    return line && `Screens yesterday: ${line}`;
  } catch (e) {
    rec.error(e, { step: "memory.nightly.screen" });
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

/** Every card on the status snapshot, the one judge of Life's health: the red ones are kept for broken setup, which tells
 * them once past `RED_CARD_DEBOUNCE_MS` (`readConfirmedRed`); what happened and is over is told here, once. After the turn,
 * so no run waits on it; a failure only logs. */
const alertCards = async (): Promise<void> => {
  try {
    const now = clock();
    const cards = await snapshot();
    const red = redCards(cards);
    recordRedCards(red, now.getTime());
    // A loop told while it lasts is not told again once it is over.
    markTold(
      await unsent(red.filter(isCrashLoopCard).map((c) => alertKeyOf(c, now)))
    );
    const past = pastCards(cards);
    if (past.length > 0) {
      await sendReport(
        past.map((c) => alertKeyOf(c, now)),
        pastReport(now.toISOString(), past)
      );
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "alert" });
  }
};

/** Before a due night: jobs that keep stopping are kept as broken at once, every other card untouched. */
const alertStoppingJobs = async (): Promise<void> => {
  try {
    const failing = redCards(await snapshot()).filter(
      (c) => c.id === "background-tasks" && c.word === "failed"
    );
    recordRedCards(failing, clock().getTime(), undefined, 0, false);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "alert" });
  }
};

/** Backfill runs once today's night succeeded (`status === "ok"`), on any tick from `FIRST_HOUR` onward so a Mac asleep during 05:00–09:00 still drains backfill after its night succeeds, while a day whose night failed 3 times does not spend backfill quota. */
export const isBackfillTurn = (
  tick: ReturnType<typeof scheduleAt>,
  night: ReturnType<typeof readState>
): boolean =>
  tick.hour >= FIRST_HOUR && night?.date === tick.date && night.status === "ok";

/** How long the day pass waits for memory to be free before leaving it to the next tick. */
const BUSY_WAIT_S = 60;

/**
 * The day pass (docs/glossary.md): the steps that say what is true now (`runDayProcessing`) over the night's own window,
 * each asking nothing when its inputs did not move. It holds the night's lock throughout, and memory's only between
 * model calls, one at a time, waiting as long as it takes to have it back: what arrives, a correction and a deletion never
 * wait for a model, and nothing is written without the lock. It fails nothing: a failure is logged and the next tick resumes.
 */
export async function dayPass(
  days: number,
  tick: ReturnType<typeof scheduleAt>
) {
  // Once the last night is good: over the reserve, today waits for the next one.
  if (readState(tick)?.status !== "ok" || (await readHeadroom()) === "over") {
    return;
  }
  // The watcher holds memory a few seconds at a time: waiting it out beats losing half an hour.
  for (let waited = 0; isLocked() && waited < BUSY_WAIT_S; waited += 1) {
    await Bun.sleep(SECOND);
  }
  if (isLocked()) {
    log("run.error", { error: "memory busy", step: "memory.day" });
    return;
  }
  const { now } = tick;
  const window = lastDays(now, days);
  await nightLocked(async () => {
    const rec = await metered("memory.day", { ...window });
    return await ended(rec, () =>
      runDayProcessing(trackProcessingSteps(rec), { now, window })
    );
  }).catch((e: unknown) => {
    if (!isModelPaused(e))
      log("run.error", { ...errorOf(e), step: "memory.day" });
  });
}

/**
 * A tick's turn on memory: the day pass, then the night when it is due. The pages first: a night takes an hour or more, and a
 * restart of Life begins it again, so they never wait for its end (23 Dec 2026: five nights cut short, no page for hours).
 * `force` skips the day's schedule and the day pass, never the lock: two nights must not write memory/ at once.
 */
export async function memoryTurn(
  days: number,
  tick: ReturnType<typeof scheduleAt>,
  force: boolean,
  emit?: (event: NightEvent) => void
) {
  const isNight = force || decide(tick, readState(tick)) === "run";
  if (isNight && !force) {
    // A night each restart cuts short never reaches the alert after it (23 Dec 2026: 21 starts, no mail). Only this card:
    // Life may still be starting, and the others would read as down.
    await alertStoppingJobs();
  }
  if (!force) {
    await dayPass(days, tick);
  }
  const failed = isNight
    ? ((await nightLocked(() => runNight(days, tick, force, emit)))?.failed ??
      Number(force))
    : 0;
  return { failed, isNight };
}

/**
 * Repo map, episodes (who the unknown people are too), extract, pages, index, then one commit "Memory: <date>" and one report email. A failed
 * step stops the run with nothing committed; the next run resumes (every step caches). launchd starts it every 30
 * minutes; unless `force`, a start does nothing before 05:00, once the day is ok, or after 3 failures (schedule.ts), and
 * a failure email goes once no try is left (`isOutOfTries`). Every tick runs the day pass first (`memoryTurn`),
 * so today has its episodes, facts and situations within the half hour (his words of 22 Dec 2026). Then the daily backup, when it is due
 * (`afterNightDue`: the night is done, on this tick or before).
 */
async function runNightly(
  days: number,
  force = false,
  emit: (event: NightEvent) => void = () => undefined
): Promise<{ failed: number }> {
  // Another install's watcher runs on this Mac (the move to the app, or a copy's own state): only that install's ticks
  // run (two would each send a report and fight over the Past calendar). Only a hand `--force` runs beside it.
  const live = holder("watch");
  if (!force && isOtherLife(live)) {
    emit({ kind: "other-install", note: live?.note });
    return { failed: 0 };
  }
  // Offline (`isModelProviderReachable`): the tick runs nothing, so it spends no try and alerts nothing.
  if (!(force || (await isModelProviderReachable()))) {
    log("offline");
    emit({ kind: "offline" });
    return { failed: 0 };
  }
  if (!force && isUpdateChecksAllowed()) {
    await installCodex("daily").catch((error: unknown) =>
      log("run.error", { ...errorOf(error), step: "codex.update" })
    );
  }
  // One-time (17 Dec 2026): the night observes too, so never before his instructions read.
  await convertInstructionsAtStart();
  const now = clock();
  // Each tick is a fresh process: the place to notice he moved (`readZoneHere`, never a TZ variable). The phone's
  // zone is read before the lock: a network read never holds memory.
  const here = await readZoneHere();
  await locked(() => noteZone(here, now));
  const tick = scheduleAt(now);
  // His model waits for his choice: memory waits with it, spending no try, while the backup and the bridges go on.
  const isPaused = await isMemoryModelPaused(readEngine());
  if (isPaused) {
    emit({ kind: "paused" });
  }
  const { failed, isNight } = isPaused
    ? { failed: 0, isNight: false }
    : await memoryTurn(days, tick, force, emit);
  let code = failed;
  // The Past calendar follows the episodes each tick, those ending in the last 3 days, and the whole of it after the
  // night (past-calendar.ts); a failure only logs, the next tick tries again.
  await syncPast(
    isNight ? undefined : new Date(now.getTime() - 3 * DAY),
    now
  ).then(
    (r) => {
      if (r) {
        emit({ kind: "past", result: r });
      }
    },
    (e: unknown) => log("run.error", { ...errorOf(e), step: "past" })
  );
  // The bridges' daily restart (`healBridges`), before the source alert judges them; a failure only logs.
  const night = readState(tick);
  if (!force && afterNightDue(tick, night, readState(tick, "bridges"))) {
    const healed = await healBridges().then(
      () => true,
      (e: unknown) => {
        log("run.error", { ...errorOf(e), step: "bridges" });
        return false;
      }
    );
    recordState(tick, healed, "bridges");
  }
  await alertCards();
  if (!force && afterNightDue(tick, night, readState(tick, "backup"))) {
    // Recorded even when it throws, so a day never tries more than 3 times.
    let backedUp = 1;
    try {
      const result = await backup();
      backedUp = Number(result.state === "failed");
      if (result.state === "failed") {
        log("run.error", { error: result.error, step: "backup" });
      }
    } finally {
      recordState(tick, backedUp === 0, "backup");
    }
    code = Math.max(code, backedUp);
  }
  // The backfill drains over ticks once today's night succeeded (`isBackfillTurn`), one twenty-minute turn per tick;
  // it never runs before `FIRST_HOUR` or on a day whose night failed. A failure only logs; the next turn retries or skips stuck weeks.
  if (!force && isBackfillTurn(tick, night)) {
    await backfill(now).catch((e: unknown) =>
      log("run.error", { ...errorOf(e), step: "backfill" })
    );
  }
  return { failed: code };
}

/** A failure while offline is the network's, not the run's: it spends no try and mails nothing; the next online tick runs it again. */
const isOfflineFailure = async (failure: unknown) =>
  Boolean(failure) && !(await isModelProviderReachable());

/**
 * What the model calls of the last 24 h spent, oldest first: a line per run, a processing run's steps each under it (every row,
 * no cap); this night's quota to `now`, the reading just made for the email.
 */
async function spent(rec: Metered, now: Quota | undefined) {
  const since = new Date(rec.now.getTime() - DAY).toISOString();
  const recent: Run[] = [];
  let cursor: string | null = null;
  do {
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
  const days = await logDays();
  for (const name of days) {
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

const reportInputOf = <T>(outcome: NightOutcome<T> | undefined): T => {
  if (outcome?.state !== "ok") {
    throw new Error("night processing did not produce its report inputs");
  }
  return outcome.result;
};

/**
 * Clears nightly-covered satellite dirty photo days ONLY when satellite Photos is enabled and actually read
 * (neither skipped nor failed), so disabling Photos or switching to local never drops pending satellite updates.
 */
export function clearProcessedNightlyDirtyPhotos(
  dirtyPhotoSnapshot: ReadonlyMap<string, number>,
  window: { from: string; to: string },
  evidence: { failed: readonly string[]; skipped: readonly string[] },
  photosDbPath?: string
): void {
  const current = settings();
  const photosSource = enabledSources(undefined, current.sources).find(
    (d) => d.photos !== undefined
  );
  if (
    current.photos?.source !== "satellite" ||
    !photosSource ||
    evidence.skipped.includes(photosSource.name) ||
    evidence.failed.includes(photosSource.name)
  ) {
    return;
  }
  const coveredDirtyPhotos = [...dirtyPhotoSnapshot.keys()].filter(
    (d) => d >= window.from && d <= window.to
  );
  if (coveredDirtyPhotos.length > 0) {
    clearDirtyPhotoDaysIfUnchanged(
      dirtyPhotoSnapshot,
      coveredDirtyPhotos,
      photosDbPath
    );
  }
}

export async function runNight(
  days: number,
  tick: ReturnType<typeof scheduleAt>,
  force: boolean,
  emit: (event: NightEvent) => void = () => undefined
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
    const dirtyPhotoSnapshot = readDirtyPhotoDayGenerations();
    const closed = closedDays(window, day);
    const stepCtx: Parameters<typeof runNightProcessing>[1] = {
      closedDays: closed,
      mayEnrich: () =>
        spareQuota().then(
          () => true,
          () => false
        ),
      now,
      since,
      window,
    };
    const results = await runNightProcessing(steps, stepCtx);
    const evidence = reportInputOf(results.gather);
    const found = reportInputOf(results.episodes);
    const extracted = reportInputOf(results.extract);
    const paged = results.pages ? reportInputOf(results.pages) : null;
    const facts = reportInputOf(results["report-facts"]);
    const { keyObservations, marked, observed, retired } = facts;
    steps.at = "actions";
    const report = await acted(now, rec);
    const archive = await archiveLine(since);
    steps.at = "commit";
    await commitMemory(["memory", "truth"], `Memory: ${day}`);
    clearProcessedNightlyDirtyPhotos(dirtyPhotoSnapshot, window, evidence);
    for (const closedDay of closed) {
      void notifyPluginEvent({
        at: now.toISOString(),
        entityId: closedDay,
        type: "day.closed",
      });
    }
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
      requestsForOwner: await readRequestsForNightReport(rec),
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
    if (isModelPaused(e)) {
      await rec.end({ offline: true });
      return { failed: 1 };
    }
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
    return { failed: 1 };
  }
  const { attempts } = recordState(tick, !failure);
  await rec.end({
    attempts,
    listed,
    needsYou,
    spending,
    ...(failure ?? { outcome: "ok" }),
  });
  if (failure) {
    // Broken setup tells it once the night is out of tries (`nightCheckOf`): the page keeps the details.
    if (force || isOutOfTries(attempts)) {
      emit({ id: await keepReport(reportKey(rec.run), mail), kind: "report" });
    }
  } else {
    let deliveryError: string | undefined;
    const id = await sendReport(reportKey(rec.run), mail, (err) => {
      deliveryError = err;
    });
    if (deliveryError !== undefined) {
      recordNightlyDelivery(tick, { error: deliveryError, ok: false });
    } else if (id !== null) {
      recordNightlyDelivery(tick, { ok: true });
    }
    emit({ id, kind: "report" });
  }
  return { failed: Number(Boolean(failure)) };
}

export type NightEvent =
  | { kind: "offline" }
  | { kind: "paused" }
  | { kind: "other-install"; note?: string }
  | { kind: "past"; result: NonNullable<Awaited<ReturnType<typeof syncPast>>> }
  | { kind: "report"; id: string | null };

const nightJob = supervisedJob({
  every: 30 * 60_000,
  failureOf: (result) =>
    result.failed > 0 ? "nightly work failed" : undefined,
  name: "nightly",
  run: runNightly,
});
export async function nightly(...args: Parameters<typeof runNightly>) {
  if (isMoveParked() || isMoveInProgress()) {
    return { failed: 0 };
  }
  return (await nightJob.perform(...args)) ?? { failed: 0 };
}
