import { cached } from "../../core/cached";
import { clock, DAY, MIN } from "../../core/clock";
import type { LogEvent } from "../../core/log";
import { recentEvents } from "../../core/log";
import { isOn, OUTPUTS } from "../../core/outputs";
import { settings } from "../../core/settings";
import { loadTruth } from "../../memory/identity/read-truth";
import { readLedger } from "../../memory/ledger/read-ledger";
import {
  enabledSources,
  keptStores,
  listening,
} from "../../memory/units/sources";
import { clip } from "../../memory/units/units";
import { isBookkeeping, TODO_CHANGE_KINDS } from "../../records/ledger-entry";
import { readContacts } from "../../sources/contacts/contacts";
import type { Descriptor } from "../../sources/shared/contract";
import { checks } from "../../todo-list/backend";
import type { Card } from "../health/card";
import { firstOf } from "../health/card";
import { crashCard } from "../health/crash-card";
import { safe } from "../health/safe-read";
import { readWatcherHealth } from "../health/watcher-health";
import type { IntegrationHealth } from "../integrations/integration-health";
import { integrationHealthOf } from "../integrations/integration-health";
import {
  integrationFactsOf,
  pendantChoiceOf,
  readIntegrationReads,
  readPayments,
} from "../integrations/integrations";
import { readListedRequests } from "../open-requests/open-requests";
import { EMAIL_STEP, reportKey } from "../outputs/report";
import { hostPlatform } from "../platform/host-platform";
import { readFullDiskAccess } from "../platform/mac-access";
import { agentServiceCard } from "./agent-service-status";
import { jobCards } from "./job-cards";
import { lifeStatus } from "./life";
import { macState } from "./mac";
import { spokenHealthCards } from "./spoken-health";

// The status snapshot: each part of Life that can break as a card, its state now, read from Life's own records and stores,
// nothing written. Only the nightly report reads it: it keeps the cards in red for broken setup (`redCards`). A card's colour is
// `toneOf`'s rule: red only when Life can't read or run a part, grey when it is just quiet, amber when quiet past its
// source's `silentAfter` (a source with parts: its quietest part).

// --- reads: each redone at most every `ms` (one nightly run reads them all) -------------------------------------------

/** Open requests for the owner still to answer. */
const pendingRequestsLeft = () =>
  safe(async () => (await readListedRequests()).length);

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
  const actions = readLedger();
  const [integration, payments, rest] = await Promise.all([
    readIntegrationReads(now),
    readPayments(now),
    Promise.all([
      cached("status", 5000, () => lifeStatus(now)),
      cached("log", 5000, () => recentEvents<LogLine>(8, "")),
      cached("mac", 15_000, () => macState()),
      cached("left", MIN, pendingRequestsLeft),
      cached("truth", MIN, () => truthState()),
      cached("contacts", 10 * MIN, () =>
        readFullDiskAccess() === "done"
          ? safe(() => readContacts().size)
          : undefined
      ),
      cached("actionChecks", MIN, checks),
    ]),
  ]);
  const [status, log, mac, left, truth, contacts, actionChecks] = rest;
  const of = (kind: string, days: number) =>
    since(
      log.filter((e) => e.kind === kind),
      days * DAY,
      t
    );
  return {
    ...integration,
    actionChecks,
    actions,
    contacts,
    errorsToday: of("run.error", 1),
    health: readWatcherHealth(),
    left,
    mac,
    payments,
    // The watcher's own rule (`watcher-health.ts`), as `lifeStatus` reports it.
    polling: status.watcher.state === "ok",
    spoken: spokenHealthCards(log, t),
    sent: of("email.sent", 2),
    status,
    truth,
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
      : clip(r.turn.error, 200),
    id: "pendant",
    name: d.label,
    tone: h.tone,
    word: h.word,
  };
}

/** What the voice server card says: why when the watcher stopped polling (its last error), else whether it ever polled. */
const polledHeadline = (r: Reads): string => {
  if (!r.polling) {
    return r.health?.lastError ?? "no poll for 15 minutes";
  }
  return r.health?.lastOkAt !== undefined && r.health.lastOkAt !== ""
    ? "polling"
    : "never polled";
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
    id: "voice-server",
    name: "voice server",
  };
}

/** A source read from its own store (`Descriptor.newest`): its failure, as broken setup says it. */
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

/** Payments while they are on: fresh, or red with the last bank sync once stale, so broken setup says so. */
function paymentsCards(r: Reads): Card[] {
  if (!r.payments) {
    return [];
  }
  const h = integrationHealthOf(r.payments.facts);
  return [
    {
      group: "sources",
      headline: h.why !== undefined && h.why !== "" ? clip(h.why, 200) : h.word,
      id: "payments",
      name: "Payments",
      tone: h.tone,
      word: h.word,
    },
  ];
}

function sourceCards(r: Reads): Card[] {
  const isPaired =
    pendantChoiceOf({
      hasPendant:
        r.life.ok === true ? Boolean(r.life.value.pendant) : undefined,
      noPendant: settings().phone?.noPendant,
    }) === "held";
  return [
    ...paymentsCards(r),
    ...enabledSources().flatMap((d) => {
      const h = integrationHealthOf(integrationFactsOf(d, r));
      if (h.state === "waiting_on_user") {
        return [unreadableCard(d, h)];
      }
      return d.kind === "voice"
        ? [...(isPaired ? [pendantCard(r, d, h)] : []), voiceServerCard(r)]
        : [sourceCard(d, h)];
    }),
    ...(r.contacts
      ? [
          {
            ...(r.contacts.ok
              ? { tone: "ok" as const, word: "readable" }
              : { tone: "bad" as const, word: "unreadable" }),
            group: "sources" as const,
            headline: r.contacts.ok ? "readable" : clip(r.contacts.error, 200),
            id: "contacts",
            name: "Contacts",
          },
        ]
      : []),
  ];
}

function captureCards(r: Reads): Card[] {
  const archiveUp = serviceOf(r, "archive")?.running === true;
  const watching = serviceOf(r, "watch")?.running === true;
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
  ];
}

/** truth/: red when the code refuses his files. */
const truthCard = (r: Reads): Card => ({
  ...(r.truth.error !== null && r.truth.error !== ""
    ? { tone: "bad", word: "refused" }
    : { tone: "ok", word: "valid" }),
  group: "memory",
  headline:
    r.truth.error !== null && r.truth.error !== ""
      ? "the code refuses it"
      : "accepted",
  id: "truth",
  name: "Truth · your files",
});

function outputCards(r: Reads): Card[] {
  const { left } = r;
  const acts = r.actions.filter(
    (a) =>
      (TODO_CHANGE_KINDS as readonly string[]).includes(a.kind) &&
      !isBookkeeping(a) &&
      r.t - Date.parse(a.at) < DAY
  );
  const failed = acts.filter((a) => a.result === "failed").length;
  const mailFailed = r.errorsToday.filter((e) =>
    e.step.startsWith(`${EMAIL_STEP}nightly`)
  ).length;
  // Alerts are told on the computer: only the report is mail.
  const mails = since(r.sent, DAY, r.t).filter(
    ({ key }) => typeof key === "string" && key.startsWith(reportKey(""))
  );
  return [
    {
      ...firstOf(
        [!isOn("todoList"), { tone: "idle", word: "off" }],
        [r.actionChecks.length > 0, { tone: "bad", word: "unreachable" }],
        [failed > 0, { tone: "warn", word: "a failure" }],
        [true, { tone: "ok", word: "ready" }]
      ),
      group: "outputs",
      headline: `${acts.length} actions today`,
      id: "todo-list",
      name: OUTPUTS.todoList.label,
    },
    {
      ...firstOf(
        [mailFailed > 0, { tone: "warn", word: `${mailFailed} failed` }],
        [
          settings().nightlyReportAccount === undefined,
          { tone: "idle", word: `kept on the ${hostPlatform.computerWord}` },
        ],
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
      id: "fact-checks",
      name: "Fact checks",
    },
  ];
}

/** Every card now: the nightly tick keeps the red ones for broken setup (`redCards`). */
export async function snapshot(now = clock()) {
  const r = await reads(now);
  return [
    ...sourceCards(r),
    ...captureCards(r),
    ...jobCards(r.status, r.t),
    crashCard(r.errorsToday, r.t),
    truthCard(r),
    ...outputCards(r),
    agentServiceCard(r.t),
    ...r.spoken,
  ];
}
