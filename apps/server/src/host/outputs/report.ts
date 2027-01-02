import { basename, join } from "node:path";

import { MIN } from "../../core/clock";
import { count } from "../../core/lists";
import { log, logFileOf, recentEvents } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { refuseOutwardInCopy } from "../../core/replay";
import { settings } from "../../core/settings";
import { draftWords } from "../../memory/asks/draft";
import type { episodes } from "../../memory/episodes/episodes";
import type { extract } from "../../memory/observations/extract";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type { pages } from "../../memory/pages/pages";
import type { scheduleAt } from "../../memory/runs/schedule";
import {
  recordNightlyDelivery,
  reserveNightlyDelivery,
} from "../../memory/runs/schedule";
import {
  dayNow,
  localDate,
  localTime,
  time,
} from "../../memory/time/zone-store";
import { when } from "../../memory/time/zone-time";
import type { describeFiles } from "../../memory/units/message-files";
import { enabledSources, listening } from "../../memory/units/sources";
import { LIFE_MAIL } from "../../memory/units/units";
import type { LedgerEntry } from "../../records/ledger-entry";
import { entryLine } from "../../records/ledger-entry";
import { mailNightlyReport } from "../../sources/mail/mail-nightly-report-send";
import type { Card } from "../health/card";
import { isCrashLoopCard } from "../health/crash-card";
import { isWatcherPolling, readWatcherHealth } from "../health/watcher-health";
import { notifyHere } from "../platform/notify";
import type { Digest, Section } from "./report-mail";
import { renderHtml } from "./report-mail";

// The nightly report, composed by code from the steps' summaries (no model): a page kept on this computer, and, once he
// turned it on, one email from his Google account to itself (`deliverNightlyReport`). `sendReport` carries the alerts (a
// failed action, a deletion's leftovers, what happened and is over): a notification here, never an email.

type Result<T extends (...args: never[]) => Promise<unknown>> = Awaited<
  ReturnType<T>
>;

/** What a finished night produced, step by step. */
export interface Night {
  /** Life's actions of the last 24 h, and what keeps it from acting (a Reminders check that failed). */
  acted: {
    actions: readonly LedgerEntry[];
    problems: string[];
  };
  /** The Agents section (`readAgentSection`): one row per registered agent, then the report lines posted since the last night, then the tokens of the agents' turns that ended since, per day and per matter, then the agent service health (`healthRowsOf`); none while the agent service is off. */
  agents: { name: string; relation: string }[];
  /** The archive's failures since the last night (`archiveLine`). */
  archive: string;
  /** The last backup (`backupLine`). */
  backup: string;
  /** The birthdays of the coming week (`readBirthdaysNear`): a name and when. */
  birthdays: { name: string; relation: string }[];
  /** The matters that ended on the night's day (`doneOf`), and how: what got done, whoever closed it. */
  done: { name: string; relation: string }[];
  /** The days whose episodes were read again, and how many episodes they hold. */
  episodes: Pick<
    Result<typeof episodes>,
    "agreement" | "episodes" | "model" | "people" | "read" | "units"
  >;
  extracted: Pick<Result<typeof extract>, "model" | "read">;
  /** The files the night read (`describeFiles`): its failed calls and missing tools never fail the night. */
  files?: Pick<
    Result<typeof describeFiles>,
    "copied" | "described" | "failed" | "missing" | "read"
  >;
  /** The first day of the window the night read, to its own day. */
  from: string;
  /** The importance-3 page lines among `observed` not retired, each with its observation (`id`) and its home page's name (`page`). */
  keyObservations: { id: string; page: string; text: string }[];
  /** Each unit holding his words to Life (its marks), read since the last night, and what the memory holds of it (`whatIsNew`). */
  marked: { name: string; relation: string }[];
  /** Observations that show and whose source line was first cited since the last good night (`newSince`): hand runs' included. */
  observed: number;
  paged: Pick<
    Result<typeof pages>,
    "changes" | "corrections" | "dropped" | "model"
  > | null;
  /** His engine's quota as the night ended (`quotaLine`), when it has one. */
  quota?: string;
  /** What waits on his word (`readRequestsForNightReport`: all but the ending checks), in their order (`requestOrderOf`): every one, none left out. */
  requestsForOwner: RequestForOwner[];
  /** Observations retired since the last good night: hand runs' included. */
  retired: number;
  /** Yesterday's time in front of each screen (`screenLine`); empty with none. */
  screen: string;
  /** What the model calls of the last 24 h spent, a line per run and per processing run's step (`spent`, nightly.ts). */
  spent: string[];
}

export const duration = (ms: number) =>
  `${Math.floor(ms / MIN)}m ${Math.round((ms % MIN) / 1000)}s`;

const percent = (x: number | null) =>
  x === null ? "-" : `${Math.round(x * 100)}%`;

/** What a check settles, in words: "settles 3 facts and 2 open matters"; a part that is zero is left out. */
const ridesText = (r: RequestForOwner["ridesOn"]) =>
  `settles ${[
    r.observations > 0 && count(r.observations, "observation"),
    r.matters > 0 && count(r.matters, "open matter"),
    r.pages > 0 && count(r.pages, "page"),
  ]
    .filter(Boolean)
    .join(" and ")}`;

/** A row of Waiting on you: its title and question; the draft in full, what is recommended, by when, who asked, its link. */
function waitingRow(c: RequestForOwner) {
  const [first] = c.options;
  return {
    name: c.title,
    relation: [
      c.question,
      ...(c.draft ? draftWords(c.draft) : []),
      ...(first && c.options.length > 1 ? [`Recommended: ${first.label}`] : []),
      ...(c.deadline !== null && c.deadline !== ""
        ? [`by ${localTime(c.deadline)}`]
        : []),
      `asked by ${c.asker}`,
      ...(c.session !== undefined && c.session !== "" ? [c.session] : []),
    ].join(" · "),
  };
}

/** One row of a section as text. */
function textLine(s: Section): string[] {
  if (s.kind === "observations") {
    return s.list.map((f) => `- ${f.text} [${f.page}]`);
  }
  if (s.kind === "changes") {
    return s.list.map(
      (c) =>
        `- ${c.page}: +${c.added} added, ${c.moved} moved to Earlier, ${c.removed} removed`
    );
  }
  return s.list.map((p) => `- ${p.name}: ${p.relation}`);
}

/** The text of a digest: the HTML's plain alternative. */
function text(d: Digest) {
  return [
    `${LIFE_MAIL.subject}${d.date} · ${d.verdict}`,
    d.models ?? "",
    "",
    ...(d.failure ? [d.failure.error, ""] : []),
    d.stats.map((s) => `${s.value} ${s.label}`).join(" · "),
    "",
    ...(d.sections ?? []).flatMap((s) =>
      s.list.length > 0
        ? [`${s.title} (${s.list.length})`, ...textLine(s), ""]
        : []
    ),
    ...d.notes,
  ].join("\n");
}

const compose = (subject: string, d: Digest) => ({
  html: renderHtml(d),
  subject: `${LIFE_MAIL.subject}${subject}`,
  text: text(d),
});

/**
 * What the night says of the watcher: off with no voice source, else polling or not, read as the report is written
 * (29 Oct: read when the night began, it was judged 20 minutes later, past `polling`'s 15).
 */
function watcherLine() {
  if (!listening()) {
    return "no voice source";
  }
  const h = readWatcherHealth();
  if (h && isWatcherPolling(h)) {
    return "the watcher is polling";
  }
  return `the watcher is NOT POLLING (last good poll ${h?.lastOkAt !== undefined && h.lastOkAt !== null && h.lastOkAt !== "" ? localTime(h.lastOkAt) : "never"}), so its store, read as it stands, may lag`;
}

/** The report of a night that committed. */
export function successReport(day: string, ms: number, n: Night) {
  const { date, weekday } = when(day);
  const changes = n.paged?.changes ?? [];
  const { actions: done, problems } = n.acted;
  const a = n.episodes.agreement;
  const requestsForOwner = n.requestsForOwner.flatMap((c) =>
    c.kind === "agent question" ? [waitingRow(c)] : []
  );
  const lifeRequests = n.requestsForOwner.filter(
    (c) => c.kind !== "agent question"
  );
  const models = [
    ...new Set(
      [n.episodes, n.extracted, n.paged].flatMap((s) => (s ? [s.model] : []))
    ),
  ].join(", ");
  // The whole subject, with nothing of the night in it: both mail readers know the report by it (`isNightlySubject`).
  return compose(`Nightly report · ${date} ${day.slice(0, 4)}`, {
    date,
    failure: null,
    models,
    notes: [
      n.paged
        ? `Corrections applied: ${n.paged.corrections}; observations retired: ${n.retired}`
        : `Pages paused for subscription reserve. Observations retired: ${n.retired}`,
      ...(lifeRequests.length > 0
        ? [
            "Checks: Life keeps using its guesses; to settle one, tell Life in a chat or the app.",
          ]
        : []),
      ...(n.paged && n.paged.dropped.length > 0
        ? [`Pages no longer kept (git has them): ${n.paged.dropped.join(", ")}`]
        : []),
      `Verdicts agree with your labels ${percent(a.agreement)} of the time (${a.labeled} labels)`,
      `Sources on: ${
        enabledSources()
          .map((s) => s.label)
          .join(", ") || "none (turn one on to start)"
      }`,
      `Voice server: ${watcherLine()}`,
      `Read ${when(n.from).date}–${date}: ${n.episodes.units} units, ${count(n.episodes.episodes, "episode")} on ${count(n.episodes.read, "day")}, ${n.extracted.read} extracted, ${n.observed} new observations since the last night, ${n.episodes.people.length} people inferred`,
      ...(n.files
        ? [
            `Files: ${n.files.described} described, ${n.files.read} read by code, ${n.files.copied} copied${n.files.failed > 0 ? `; ${count(n.files.failed, "call")} failed (a file still not described stays a tag until the next night)` : ""}${n.files.missing.length > 0 ? `; not on PATH: ${n.files.missing.join(", ")}` : ""}`,
          ]
        : []),
      n.archive,
      n.backup,
      ...(n.quota !== undefined && n.quota !== "" ? [n.quota] : []),
      ...(n.screen ? [n.screen] : []),
      ...n.spent,
      "Failures: none",
    ],
    preheader: `${count(n.keyObservations.length, "new key observation")} on ${count(changes.length, "page")}, ${count(n.episodes.people.length, "new person")}. Verdicts agree ${percent(a.agreement)}.`,
    sections: [
      { kind: "pairs", list: requestsForOwner, title: "Waiting on you" },
      { kind: "pairs", list: n.agents, title: "Agents" },
      { kind: "pairs", list: n.birthdays, title: "Birthdays" },
      { kind: "pairs", list: n.done, title: "Done" },
      {
        kind: "pairs",
        list: lifeRequests.map((c) => ({
          name: c.question,
          relation: `${c.context !== null && c.context !== "" ? `${c.context} · ` : ""}${ridesText(c.ridesOn)}`,
        })),
        title: "Checks",
      },
      {
        kind: "pairs",
        list: [
          ...problems.map((relation) => ({ name: "Problem", relation })),
          ...done.map((x) => ({
            name: `${time(x.at)} · ${x.kind}`,
            relation: entryLine(x),
          })),
        ],
        title: "Actions",
      },
      { kind: "pairs", list: n.marked, title: "Told Life" },
      {
        kind: "observations",
        list: n.keyObservations,
        title: "What it found",
      },
      { kind: "pairs", list: n.episodes.people, title: "New people" },
      { kind: "changes", list: changes, title: "What changed" },
    ],
    stats: [
      {
        label: "new key observations",
        value: String(n.keyObservations.length),
      },
      { label: "pages changed", value: String(changes.length) },
      { label: "people inferred", value: String(n.episodes.people.length) },
      { label: "agreement", value: percent(a.agreement) },
      { label: "duration", value: duration(ms) },
      { label: "units read", value: String(n.episodes.units) },
    ],
    verdict: "OK · memory committed",
    weekday,
  });
}

/** The report of a run (a night, a backfill) that stopped at `step`, at `at`, and will not try again. */
export function failureReport(
  at: string,
  ms: number,
  step: string,
  error: string
) {
  const { date, weekday } = when(localDate(at));
  return compose(`${date} · failed at ${step}`, {
    date,
    failure: { error, step },
    notes: ["Nothing was committed.", `Details: derived/log/${logFileOf(at)}`],
    preheader: `Stopped at ${step} after ${duration(ms)}: ${error}`,
    stats: [
      { label: "stopped at", value: step },
      { label: "after", value: duration(ms) },
    ],
    verdict: `FAILED at ${step}`,
    weekday,
  });
}

/** An alert: one failure box (or an all-clear) and a few notes, none of the nightly's digest. */
function alert(
  at: string,
  label: string,
  a: Pick<Digest, "failure" | "notes" | "preheader" | "stats" | "verdict"> & {
    subject: string;
  }
) {
  const { date, weekday } = when(localDate(at));
  const { subject, ...rest } = a;
  return compose(subject, { date, label, weekday, ...rest });
}

/** The alert for an action that failed: his words are in it, so he can do the thing by hand. */
export const actFailedReport = (a: LedgerEntry) => {
  const title = typeof a.after.title === "string" ? a.after.title : a.target;
  return alert(a.at, "Life action", {
    failure: { error: a.error ?? "", step: `${a.kind} ${a.target}` },
    notes: [
      `You said: “${a.instruction?.quote}”`,
      `Do it by hand, after a look at what is already there. Details: derived/log, memory/ledger.jsonl (${a.id})`,
    ],
    preheader: `Could not ${a.kind} “${title}”: ${a.error}`,
    stats: [{ label: "at", value: time(a.at) }],
    subject: `could not ${a.kind}: ${title}`,
    verdict: "FAILED",
  });
};

/** The alert for to-dos a deletion could not take off his list, each by its title and why: the deletion stands, so he takes them off by hand. */
export const todosLeftReport = (
  at: string,
  left: readonly { error: string; title: string }[]
) => {
  const count = `${left.length} to-do${left.length === 1 ? "" : "s"}`;
  return alert(at, "Life action", {
    failure: {
      error: left.map((l) => `“${l.title}”: ${l.error}`).join("\n"),
      step: "take to-dos off your list",
    },
    notes: ["The deletion is done. Take these off your list by hand."],
    preheader: `Still on your list: ${left.map((l) => l.title).join(", ")}`,
    stats: [{ label: "at", value: time(at) }],
    subject: `${count} still on your list after a deletion`,
    verdict: "FAILED",
  });
};

/** What happened, and isn't broken now: a crash loop that ended, a spoken request that got no answer. Told once, on the computer. A recording still missing is broken. */
const isPast = (c: Card) =>
  (isCrashLoopCard(c) && c.tone !== "bad") ||
  (c.tone === "bad" &&
    c.id.startsWith("spoken-") &&
    c.id !== "spoken-recording");
export const pastCards = (cards: readonly Card[]) => cards.filter(isPast);

/** The cards in red, something of Life's broken now: broken setup tells them (`recordRedCards`); amber and idle don't. */
export const redCards = (cards: readonly Card[]) =>
  cards.filter((c) => c.tone === "bad" && !isPast(c));

/** A past card's alert key: one a day per problem; a crash loop's, on the day of its last crash. */
export const alertKeyOf = (c: Pick<Card, "at" | "id" | "word">, now: Date) =>
  isCrashLoopCard(c) && c.at !== undefined && c.at !== null && c.at !== ""
    ? `alert/${c.id}/loop/${localDate(c.at)}`
    : `alert/${c.id}/${c.word}/${dayNow(now)}`;

/** The alert for what happened (`pastCards`), each in its card's words. */
export const pastReport = (
  at: string,
  past: { headline: string; name: string; word: string }[]
) =>
  alert(at, "Life health", {
    failure: {
      error: past.map((c) => `${c.name}: ${c.headline}`).join("; "),
      step: "its status",
    },
    notes: ["Details: the menu bar's rows, derived/log"],
    preheader: `What happened: ${past.map((c) => c.name).join(", ")}.`,
    stats: past.map((c) => ({ label: c.name, value: c.word })),
    subject: past.map((c) => `${c.name} ${c.word}`).join(", "),
    verdict: "FAILING",
  });
export type Mail = ReturnType<typeof compose>;

let sent: Set<string> | undefined;
/** The keys among `keys` not sent yet: the `email.sent` log of the last 8 days, read once per process. */
export async function unsent(keys: string[]) {
  sent ??= new Set(
    (await recentEvents<{ key: string }>(8, "email.sent")).map((e) => e.key)
  );
  const seen = sent;
  return keys.filter((k) => !seen.has(k));
}

/** The cards among `cards` whose alert has not gone out yet. */
export async function untoldCards(cards: readonly Card[], now: Date) {
  const keys = new Set(await unsent(cards.map((c) => alertKeyOf(c, now))));
  return cards.filter((c) => keys.has(alertKeyOf(c, now)));
}

/** A failed delivery is logged as a run error of step `email.<kind>` (`sendReport`). */
export const EMAIL_STEP = "email.";

/** The nightly report's key: its page's by its run, its email's by its day. */
export const reportKey = (runOrDay: string) => `nightly/${runOrDay}`;

/**
 * Tells an alert once per key (`<kind>/<run or incident>`; the kind names the step in the log), on the computer
 * (`onMac`): it never waits on mail (28 Dec 2026). Skipped when every key went out already (`unsent`), one `email.sent`
 * line per new key. A failure is logged and returns null: the caller may try again.
 */
export async function sendReport(id: string | string[], mail: Mail) {
  const keys = await unsent([id].flat());
  if (keys.length === 0) {
    return null;
  }
  try {
    refuseOutwardInCopy("a report");
    const sentAs = await onMac(keys, mail);
    recordSent(keys, sentAs);
    return sentAs;
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: `${EMAIL_STEP}${keys[0]?.split("/")[0]}`,
    });
    return null;
  }
}

/**
 * The good night's report: its page kept on this computer, saying nothing (his pick P3, 28 Dec 2026), then one email
 * while he has it on. The day's one try is taken in the nightly's record before Gmail is asked, so no run, forced ones included,
 * sends a day twice; how it went is recorded there. Its answer is the page.
 */
export async function deliverNightlyReport(
  night: { day: string; run: string; tick: ReturnType<typeof scheduleAt> },
  mail: Mail,
  send: typeof mailNightlyReport = mailNightlyReport
): Promise<string> {
  const page = await keepReport(reportKey(night.run), mail);
  const to = settings().nightlyReportAccount;
  if (to === undefined) {
    return page;
  }
  try {
    refuseOutwardInCopy("a report");
    if (!reserveNightlyDelivery(night.tick, night.day, to)) {
      return page;
    }
    const id = await send(to, { ...mail, file: basename(page) });
    recordNightlyDelivery(night.tick, { ok: true });
    log("email.sent", { id, key: reportKey(night.day) });
  } catch (e) {
    const err = errorOf(e);
    log("run.error", { ...err, step: `${EMAIL_STEP}nightly` });
    recordNightlyDelivery(night.tick, { error: err.error, ok: false });
  }
  return page;
}

/** One `email.sent` line per key, by the way it went. */
function recordSent(keys: readonly string[], id: string) {
  for (const key of keys) {
    log("email.sent", { id, key });
    sent?.add(key);
  }
}

/** Where reports kept on the Mac go: one page each, the app's to open. */
export const REPORTS = join(LIFE_STATE_DIR, "reports");

/** Keeps a report as a page in the state's reports/ (the app shows it), saying nothing: what it tells has its own way to him. Its id is its file. */
export async function keepReport(id: string, mail: Mail) {
  // Windows takes no colon in a file's name, and a key can hold an instant.
  const file = join(REPORTS, `${id.replaceAll(/[/:]/gu, "-")}.html`);
  await Bun.write(file, mail.html);
  return file;
}

/** A report kept as a page and announced by a notification: no account, no address. A page that can't be kept never silences it. */
async function onMac(keys: string[], mail: Mail) {
  const id = keys[0] ?? "report";
  const file = await keepReport(id, mail).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "report.page" });
    return id;
  });
  await notifyHere(mail.subject, mail.text.split("\n")[0] ?? "");
  return file;
}

/** Marks `keys` as told another way (`sendReport` then skips them). */
export const markTold = (keys: string[]) => recordSent(keys, "broken-setup");
