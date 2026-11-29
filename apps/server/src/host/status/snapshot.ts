import { join } from "node:path";
import { cached, safe } from "../../core/cached";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { filesIn, readLineCount } from "../../core/files";
import { type LogEvent, recentEvents } from "../../core/log";
import { isOn, OUTPUTS } from "../../core/outputs";
import { changeFeed } from "../../memory/changes";
import { OBSERVATIONS, readLedger } from "../../memory/memory-files";
import { loadTruth } from "../../memory/read-truth";
import { enabledSources, keptStores, listening } from "../../memory/sources";
import { clip } from "../../memory/units";
import { hasQuota, llmFor, readEngine } from "../../models/llm";
import { isBookkeeping, TODO_CHANGE_KINDS } from "../../records/ledger-entry";
import { readContacts } from "../../sources/contacts";
import type { Descriptor } from "../../sources/contract";
import { checks } from "../../todo-list/backend";
import { backupWarningOf, readBackup } from "../backup";
import { readHealth } from "../health";
import { inboxChecksNow } from "../inbox";
import {
  type IntegrationHealth,
  integrationHealthOf,
} from "../integration-health";
import { integrationFactsOf, readIntegrationReads } from "../integrations";
import { EMAIL_STEP, mailedTo } from "../report";
import { type Card, firstOf } from "./card";
import { crashCard } from "./crash-card";
import { deskCard } from "./desk-card";
import { lifeStatus } from "./life";
import { macCard, macState } from "./mac";

// The status snapshot: every part of Life as a card, each with its state now, read from Life's own records and stores,
// nothing written. Only the nightly report reads it: it mails the cards in red (`redCards`). A card's colour is
// `toneOf`'s rule: red only when Life can't read or run a part, grey when it is just quiet, amber when quiet past its
// source's `silentAfter` (a source with parts: its quietest part).

// --- reads: each redone at most every `ms` (one nightly run reads them all) -------------------------------------------

async function memoryCounts() {
  const observations = await filesIn(OBSERVATIONS);
  return {
    left: await safe(async () => (await inboxChecksNow()).length),
    observations: observations.reduce(
      (n, m) => n + readLineCount(join(OBSERVATIONS, m)),
      0
    ),
  };
}

/** His corrections not yet reflected in the index and the pages (`read_memory_changes`' `reflected: false`), 20 pages at most. */
async function unreflected() {
  let cursor: string | undefined;
  let open = 0;
  for (let i = 0; i < 20; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: pages follow one another
    const page = await changeFeed({
      cursor,
      limit: 500,
      types: ["correction"],
    });
    open += page.items.filter(
      (it) => (it as { reflected?: boolean | null }).reflected === false
    ).length;
    cursor = page.cursor ?? undefined;
    if (!cursor || page.remaining === 0) {
      break;
    }
  }
  return open;
}

/** truth/: whether the code accepts it. */
async function truthState() {
  const loaded = await safe(loadTruth);
  return { error: loaded.ok ? null : loaded.error };
}

type LogLine = LogEvent & Record<string, unknown>;
const since = (list: LogLine[], ms: number, now: number) =>
  list.filter((e) => now - Date.parse(e.at) < ms);

// --- the status snapshot ------------------------------------------------------------------------------------------------------

/** Every read the status snapshot is made of, each cached for as long as it may lag; the integrations' reads are shared. */
async function reads(now: Date) {
  const t = now.getTime();
  const [integration, rest] = await Promise.all([
    readIntegrationReads(now),
    Promise.all([
      cached("status", 5000, () => lifeStatus(now)),
      cached("log", 5000, () => recentEvents<LogLine>(8, "")),
      cached("mac", 15_000, () => macState()),
      cached("mem", MIN, () => memoryCounts()),
      cached("unreflected", 5 * MIN, () => safe(unreflected)),
      cached("truth", MIN, () => truthState()),
      cached("contacts", 10 * MIN, () => safe(() => readContacts().size)),
      readLedger(),
      cached("actionChecks", MIN, checks),
    ]),
  ]);
  const [status, log, mac, mem, open, truth, contacts, actions, actionChecks] =
    rest;
  const of = (kind: string, days: number) =>
    since(
      log.filter((e) => e.kind === kind),
      days * DAY,
      t
    );
  const mcp = of("mcp.call", 2);
  return {
    ...integration,
    actionChecks,
    actions,
    contacts,
    errorsToday: of("run.error", 1),
    health: readHealth(),
    mac,
    mcp,
    mem,
    models: of("model.run", 1),
    open,
    // The watcher's own rule (`health.ts`), as `lifeStatus` reports it.
    polling: status.watcher.state === "ok",
    quotas: of("quota.read", 8),
    sent: of("email.sent", 2),
    status,
    truth,
    writes: of("calendar.write", 2),
  };
}

type Reads = Awaited<ReturnType<typeof reads>>;
const serviceOf = (r: Reads, name: string) =>
  r.mac.services.find((s) => s.name === name);

/** The Pendant, as the voice server last heard from the phone, and the newest speech the watcher folded in. */
function pendantCard(r: Reads, d: Descriptor, h: IntegrationHealth): Card {
  const pendant = r.life.ok ? r.life.value.pendant : undefined;
  return {
    group: "sources",
    // Red when the newest speech can't be read: why, not the phone's state.
    headline: r.turn.ok
      ? (pendant?.recording ?? "unknown")
      : clip(String(r.turn.error), 200),
    id: "pendant",
    name: d.label,
    tone: h.tone,
    word: h.word,
  };
}

/** What the voice server card says: why when the watcher stopped polling (its last error), else whether it ever polled. */
const polledHeadline = (r: Reads) => {
  if (!r.polling) {
    return r.health?.lastError ?? "no poll for 15 minutes";
  }
  return r.health?.lastOkAt ? "polling" : "never polled";
};

function voiceServerCard(r: Reads): Card {
  const retrying = (r.health?.consecutiveErrors ?? 0) > 0;
  return {
    ...firstOf(
      [!r.polling, { tone: "bad", word: "not polling" }],
      [retrying, { tone: "warn", word: "retrying" }],
      [true, { tone: "ok", word: "polling" }]
    ),
    group: "sources",
    headline: polledHeadline(r),
    id: "lifelog",
    name: "voice server",
  };
}

/** A source read from its own store (`Descriptor.newest`): its failure, as the alert mails it. */
function sourceCard(d: Descriptor, h: IntegrationHealth): Card {
  const red = h.tone === "bad";
  // Why it is red, in its headline and the source alert.
  const cause = h.why ?? "cannot be read";
  return {
    group: "sources",
    headline: red ? clip(cause, 200) : h.word,
    id: d.name,
    name: d.label,
    tone: h.tone,
    word: h.word,
  };
}

/**
 * A source he turned on that can't be read now (not set up, or its access gone): what it needs. Its units are kept. An
 * imported one with nothing imported is idle: nothing fails, there is nothing to read yet. Its headline is what it waits
 * on (`integrationHealthOf`'s why).
 */
const unreadableCard = (d: Descriptor, h: IntegrationHealth): Card => ({
  group: "sources",
  headline: h.why ?? "",
  id: d.name,
  name: d.label,
  tone: h.tone,
  word: h.word,
});

function sourceCards(r: Reads): Card[] {
  return [
    ...enabledSources().flatMap((d) => {
      const h = integrationHealthOf(integrationFactsOf(d, r));
      if (h.state === "waiting_on_user") {
        return [unreadableCard(d, h)];
      }
      return d.kind === "voice"
        ? [pendantCard(r, d, h), voiceServerCard(r)]
        : [sourceCard(d, h)];
    }),
    {
      ...(r.contacts.ok
        ? { tone: "ok", word: "readable" }
        : { tone: "bad", word: "unreadable" }),
      group: "sources",
      headline: r.contacts.ok
        ? "readable"
        : clip(String(r.contacts.error), 200),
      id: "contacts",
      name: "Contacts",
    },
  ];
}

function captureCards(r: Reads): Card[] {
  const archiveUp = serviceOf(r, "archive")?.running;
  const watching = serviceOf(r, "watch")?.running;
  const calls = since(r.mcp, DAY, r.t);
  return [
    {
      ...firstOf(
        [!archiveUp, { tone: "bad", word: "stopped" }],
        [r.failingStores.size > 0, { tone: "bad", word: "store failing" }],
        [true, { tone: "ok", word: "copying" }]
      ),
      group: "capture",
      headline: archiveUp
        ? `every 5 s · ${keptStores().length} stores`
        : "stopped",
      id: "archive",
      name: "Archive",
    },
    {
      ...firstOf(
        [!listening(), { tone: "idle", word: "no voice source" }],
        [!watching, { tone: "bad", word: "stopped" }],
        [!r.polling, { tone: "bad", word: "not polling" }],
        [true, { tone: "ok", word: "hearing" }]
      ),
      group: "capture",
      headline: r.polling ? "hearing" : "not polling",
      id: "watcher",
      name: "Watcher",
    },
    {
      group: "capture",
      headline: `${calls.length} calls today`,
      id: "connector",
      name: OUTPUTS.connector.label,
      ...(isOn("connector")
        ? { tone: "ok", word: "serving" }
        : { tone: "idle", word: "off" }),
    },
  ];
}

interface Processing {
  processingRun?: string | null;
  processingStep?: string | null;
  since?: string;
  state: string;
}
type ProcessingRun = Reads["status"]["nightly"];

/** A processing run: its last run. */
function processingRunCard(
  r: Reads,
  id: string,
  name: string,
  s: ProcessingRun
): Card {
  const proc = r.status.processing as Processing;
  const running =
    proc.state === "running" &&
    !!proc.processingRun?.startsWith(`memory.${id}/`);
  const step = proc.processingStep?.replace("memory.", "") ?? "running";
  const { latest } = s;
  const headline = firstOf(
    [running, { tone: "busy", word: "running since" }],
    [!!latest?.endedAt, { tone: "ok", word: "ran" }],
    [true, { tone: "idle", word: "idle" }]
  ).word;
  return {
    ...firstOf(
      [running, { tone: "busy", word: step }],
      [latest?.outcome === "failed", { tone: "bad", word: "failed" }],
      [!!latest, { tone: "ok", word: "ok" }],
      [true, { tone: "idle", word: "none in 7 days" }]
    ),
    at: running ? proc.since : latest?.endedAt,
    group: "pipeline",
    headline,
    id,
    name,
  };
}

function backupCard(r: Reads): Card {
  const b = readBackup();
  const warn = backupWarningOf(r.now, b);
  return {
    ...firstOf(
      [!isOn("backup"), { tone: "idle", word: "off" }],
      [!!b?.error, { tone: "bad", word: "failed" }],
      [!!warn, { tone: "warn", word: warn ?? "" }],
      [true, { tone: "ok", word: "ok" }]
    ),
    at: b?.okAt,
    group: "pipeline",
    headline: warn === "old" ? "over 48 h old, last" : "snapshot kept",
    id: "backup",
    name: OUTPUTS.backup.label,
  };
}

function engineCard(r: Reads): Card {
  const metered = hasQuota();
  // An older engine's reading never shows on one with no quota.
  const q = metered
    ? (r.quotas.findLast((x) => typeof x.used === "number") as
        | { used: number }
        | undefined)
    : undefined;
  const thinking =
    (r.status.processing as Processing).state === "running" ||
    since(r.models, 2 * MIN, r.t).length > 0;
  // With a quota, how full it is; else the model as he would name it, the deep tier's without its author and hosts.
  const quotaText = q ? `${q.used}% of the week` : "quota not read";
  const headline = metered
    ? quotaText
    : (llmFor("deep").model.split("@")[0]?.split("/").at(-1) ?? "");
  return {
    ...firstOf(
      [metered && !q, { tone: "idle", word: "unread" }],
      [(q?.used ?? 0) > 75, { tone: "warn", word: "over reserve" }],
      [thinking, { tone: "busy", word: "thinking" }],
      [true, { tone: "ok", word: metered ? "spare" : "ready" }]
    ),
    group: "pipeline",
    headline,
    id: "engine",
    name: `Engine · ${readEngine()}`,
  };
}

/** A calendar Life writes to: its events written in 2 days, told apart by what each shows (`by`, a log field); failing when its sync, run twice an hour, failed within the hour. */
function calendarCard(
  r: Reads,
  id: "appointments" | "past",
  by: "appointment" | "episode"
): Card {
  const writes = r.writes.filter((e) => by in e);
  const n = writes.length;
  const failed = since(r.errorsToday, HOUR, r.t).findLast((e) => e.step === id);
  return {
    group: "pipeline",
    headline: n ? `${n} events in 2 days` : "nothing written in 2 days",
    id,
    name: OUTPUTS[`${id}Calendar`].label,
    ...firstOf(
      [!isOn(`${id}Calendar`), { tone: "idle", word: "off" }],
      [!!failed, { tone: "warn", word: "failing" }],
      [n > 0, { tone: "ok", word: "syncing" }],
      [true, { tone: "idle", word: "quiet" }]
    ),
  };
}

function pipelineCards(r: Reads): Card[] {
  const { nightly } = r.status;
  return [
    processingRunCard(r, "nightly", "Nightly", nightly),
    backupCard(r),
    engineCard(r),
    calendarCard(r, "past", "episode"),
    calendarCard(r, "appointments", "appointment"),
  ];
}

function memoryCards(r: Reads): Card[] {
  const { mem, open, truth } = r;
  const toReflect = open.ok ? open.value : 0;
  return [
    {
      ...(toReflect > 0
        ? { tone: "teal", word: `${toReflect} to reflect` }
        : { tone: "ok", word: "current" }),
      group: "memory",
      headline: `${mem.observations.toLocaleString("en-US")} observations`,
      id: "memory",
      name: "Memory",
    },
    {
      ...(truth.error
        ? { tone: "bad", word: "refused" }
        : { tone: "ok", word: "valid" }),
      group: "memory",
      headline: truth.error ? "the code refuses it" : "accepted",
      id: "truth",
      name: "Truth · your files",
    },
    {
      group: "memory",
      headline: "search index",
      id: "index",
      name: "Index",
      tone: r.status.indexBuiltAt ? "ok" : "idle",
      word: r.status.indexBuiltAt ? "built" : "none",
    },
  ];
}

/** Who made a connector call: its agent (its grant's claim), or a plain app. */
const callerOf = (agent: unknown) =>
  typeof agent === "string" ? agent : "an app";

function outputCards(r: Reads): Card[] {
  const { left } = r.mem;
  const calls = since(r.mcp, DAY, r.t);
  const byClient = Map.groupBy(calls, (c) => callerOf(c.agent));
  const acts = r.actions.filter(
    (a) =>
      (TODO_CHANGE_KINDS as readonly string[]).includes(a.kind) &&
      !isBookkeeping(a) &&
      r.t - Date.parse(a.at) < DAY
  );
  const failed = acts.filter((a) => a.result === "failed").length;
  const mailFailed = r.errorsToday.filter((e) =>
    String(e.step).startsWith(EMAIL_STEP)
  ).length;
  const mails = since(r.sent, DAY, r.t);
  return [
    {
      group: "outputs",
      headline: `${byClient.size} client${byClient.size === 1 ? "" : "s"} today`,
      id: "clients",
      name: "MCP clients",
      tone: byClient.size ? "ok" : "idle",
      word: byClient.size ? "connected" : "quiet",
    },
    {
      ...firstOf(
        [!isOn("todoList"), { tone: "idle", word: "off" }],
        [r.actionChecks.length > 0, { tone: "bad", word: "unreachable" }],
        [failed > 0, { tone: "warn", word: "a failure" }],
        [true, { tone: "ok", word: "ready" }]
      ),
      group: "outputs",
      headline: `${acts.length} actions today`,
      id: "reminders",
      name: OUTPUTS.todoList.label,
    },
    {
      ...firstOf(
        [mailFailed > 0, { tone: "warn", word: `${mailFailed} failed` }],
        [!mailedTo(), { tone: "idle", word: "kept on the Mac" }],
        [true, { tone: "ok", word: "sending" }]
      ),
      group: "outputs",
      headline: `${mails.length} sent today`,
      id: "email",
      name: "Email",
    },
    {
      ...(left.ok
        ? {
            tone: "ok",
            word: left.value === 0 ? "all answered" : "waiting",
          }
        : { tone: "bad", word: "unreadable" }),
      group: "outputs",
      headline: left.ok ? `${left.value} to answer` : clip(left.error, 200),
      id: "check",
      name: "Fact checks",
    },
  ];
}

/** Every card now: the nightly report's alert mails the red ones (`redCards`). */
export async function snapshot(now = clock()) {
  const r = await reads(now);
  return [
    ...sourceCards(r),
    ...captureCards(r),
    crashCard(r.errorsToday, r.t),
    ...pipelineCards(r),
    ...memoryCards(r),
    ...outputCards(r),
    deskCard(r.t),
    macCard(r.mac),
  ];
}
