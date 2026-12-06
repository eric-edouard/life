// Proof of concept: not part of Life, owner-only: his working system until he says otherwise. See README.md.
// T3 sessions do the work; Life's connector supplies reads and events; this script (no model) wakes sessions.

import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { answerArgsOf, HOLD_MS, Refused, watchAsks } from "./asks";
import {
  DIR,
  isLifeUp,
  type Polled,
  pair,
  poll,
  readJson,
  tool,
  writeJson,
} from "./connector";
import { factOf, pollsOf } from "./event-routes";
import {
  isReadOf,
  missedOf,
  nextNewsOf,
  type Reads,
  untilNews,
  watchSaved,
} from "./holds";
import {
  holdChangesOf,
  logStepIns,
  readHisMessages,
  type StepIn,
  stepInsSummaryOf,
} from "./step-ins";
import { sendToThread } from "./t3-send";
import {
  readWakes,
  summaryOf,
  unwokenOf,
  type Wake,
  wakesOfDay,
} from "./wakes";

const HOME = homedir();
const WAITS = join(DIR, "waits");
const T3 = process.env.T3_BIN ?? join(HOME, ".local/bin/t3");
/** T3's own store, read-only: who wrote each message (as Life's T3 seat reads it, #2073). */
const T3_HOME = process.env.T3CODE_HOME ?? join(HOME, ".t3");
const T3_STORE = join(T3_HOME, "userdata/statev2.sqlite");
const LABEL = "com.t3-life-poc.watcher";
const PLIST = join(HOME, "Library/LaunchAgents", `${LABEL}.plist`);
/**
 * The least time between two ticks: a Life down, or one that holds no poll, never spins the watcher; an agent of his
 * waking within 15 s is soon enough (the owner, 6 Dec 2026).
 */
const TICK_MS = 15_000;
const MATTERS_EVERY_MS = 60_000;
/**
 * The fallback: how often a tick reads every stream, not only those whose held poll brought news. What it finds there
 * a hold missed, logged as a count (`trigger.missed`).
 */
const FULL_EVERY_MS = 10 * 60_000;
/** How often the matters its waits watch are read for his hold: no event names a hold change, and it only feeds the step-ins log. */
const HOLDS_EVERY_MS = 300_000;
/** When the holds were last read (`logHisSteps`). */
let holdsReadAt = 0;
const SPACES = /\s+/;
const DECISION_EVENTS = [
  "decision.answered",
  "decision.lapsed",
  "decision.withdrawn",
  "decision.revision_asked",
];

// ---- Files -----------------------------------------------------------------------------------------------------------

/** What a session waits for: Life's `EventFilter`s, the decisions and matters it owns, an optional deadline. */
export interface Wait {
  events?: Record<string, unknown>[];
  matters?: string[];
  reason?: string;
  until?: string;
}

/** The watcher's own memory: cursors and what it already woke. */
export interface State {
  /** A poll's cursor, by thread and filter, or by decision event name. */
  cursors: Record<string, string>;
  /** Since when Life has not answered: no session is woken until it is back. */
  downSince?: number;
  /** Thread → the `until` it was already woken for. */
  fired: Record<string, string>;
  /** Matter → since when he holds it ("I'm handling it"), for the matters sessions own. */
  held: Record<string, string>;
  /** A wait's stream (`streamKeyOf`) → the refusal its session was already told of (Life's reason). */
  refused: Record<string, string>;
  /** The newest of his own messages already logged (T3's `created_at`). */
  typedUntil?: string;
}

/** Written by the CLI only (the watcher owns state.json): the main session and its project. */
interface Main {
  project: string;
  thread: string;
}
const mainPath = join(DIR, "main.json");
const readMain = () => readJson<Main | null>(mainPath, null);
/** Decision id → the thread that asked it, appended by `call --thread`. */
const decisionsPath = join(DIR, "decisions.jsonl");
const readDecisionThreads = (): Record<string, string> =>
  Object.fromEntries(
    (existsSync(decisionsPath) ? readFileSync(decisionsPath, "utf8") : "")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const d = JSON.parse(l) as { id: string; thread: string };
        return [d.id, d.thread];
      })
  );

const statePath = join(DIR, "state.json");
const readState = (): State => ({
  cursors: {},
  fired: {},
  held: {},
  refused: {},
  ...readJson<Partial<State>>(statePath, {}),
});

const readWaits = () =>
  existsSync(WAITS)
    ? readdirSync(WAITS)
        .filter((f) => f.endsWith(".json"))
        .map((f) => ({
          thread: f.slice(0, -5),
          wait: readJson<Wait>(join(WAITS, f), {}),
        }))
    : [];

// ---- Waking ----------------------------------------------------------------------------------------------------------

/** Posts `message` into a T3 thread: steers its running turn, or starts one on an idle thread. Never queues. */
const send = (thread: string, message: string) =>
  sendToThread({ dir: DIR, t3: T3, t3Home: T3_HOME }, thread, message);

async function wake(w: Omit<Wake, "at" | "delivery">, message: string) {
  const { delivery } = await send(w.thread, message);
  appendFileSync(
    join(DIR, "wakes.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), ...w, delivery })}\n`
  );
}

async function logHisSteps(
  state: State,
  waits: ReturnType<typeof readWaits>,
  readMatters: boolean
) {
  const project = readMain()?.project;
  if (project && existsSync(T3_STORE)) {
    const typed = readHisMessages(T3_STORE, project, state.typedUntil ?? "");
    logStepIns(DIR, typed);
    state.typedUntil = typed.at(-1)?.at ?? state.typedUntil;
  }
  if (!readMatters || Date.now() - holdsReadAt < HOLDS_EVERY_MS) {
    return;
  }
  holdsReadAt = Date.now();
  const owned = new Set(waits.flatMap((w) => w.wait.matters ?? []));
  if (owned.size === 0) {
    return;
  }
  // One read of every open matter, never `ifNot`: its version doesn't carry his hold.
  const { matters } = (await tool("read_matters", { state: "open" })) as {
    matters: { id: string; ownerHoldsSince?: string }[];
  };
  // A matter no longer open (closed, or retired by a re-group) is skipped: the session's own wake tells it nothing new.
  const now = Object.fromEntries(
    matters.filter((m) => owned.has(m.id)).map((m) => [m.id, m.ownerHoldsSince])
  );
  logStepIns(
    DIR,
    holdChangesOf(
      state.held,
      now,
      (m) =>
        waits.filter((w) => w.wait.matters?.includes(m)).map((w) => w.thread),
      new Date().toISOString()
    )
  );
}

const lagOf = (stamps: string[]) =>
  Math.max(...stamps.map((t) => Date.now() - Date.parse(t)));

/** One event's matches past `cursor`, every page; none on a first poll (no cursor: it starts at now). */
async function pollPast(
  name: string,
  args: Record<string, unknown>,
  from: string | undefined
) {
  const events: Polled["events"] = [];
  let cursor = from;
  let more = true;
  while (more) {
    // biome-ignore lint/performance/noAwaitInLoops: a page's cursor starts the next
    const page = await poll(name, args, cursor);
    if (from !== undefined) {
      events.push(...page.events);
    }
    // A channel's first poll that could not read answers a null cursor.
    ({ cursor, hasMore: more } = page);
  }
  return { cursor, events };
}

/**
 * A wait's streams past their own cursors: its messages when `reads` names them, calls, payments and arrivals (minutes
 * after the fact, each read looking back days) only on `slow` ticks. What they hold and where each stream now stands.
 */
async function readWaitStreams(
  state: State,
  thread: string,
  wait: Wait,
  slow: boolean,
  reads: Reads
) {
  const hits: Polled["events"] = [];
  const next: Record<string, string> = {};
  /** Streams Life refused, each with why: the others still read. */
  const refused: { key: string; why: string }[] = [];
  let missed = 0;
  for (const { args, isHeld, key, name } of waitReadsOf(
    state,
    thread,
    wait,
    reads,
    slow
  )) {
    // biome-ignore lint/performance/noAwaitInLoops: one poll at a time keeps the connector calm
    const read = await pollPast(name, args, state.cursors[key]).catch((e) => {
      if (!(e instanceof Refused)) {
        throw e;
      }
      refused.push({ key, why: e.message });
    });
    if (!read) {
      continue;
    }
    delete state.refused[key];
    hits.push(...read.events);
    if (isHeld) {
      missed += missedOf(reads, key, state.cursors[key], read.events);
    }
    // A first poll that could not read returns no cursor: the next one starts again.
    if (read.cursor) {
      next[key] = read.cursor;
    }
  }
  return { hits, missed, next, refused };
}

/** A wait's matches (`readWaitStreams`) wake its thread, with every match in one message. */
async function wakeOnEvents(
  state: State,
  thread: string,
  wait: Wait,
  slow: boolean,
  woken: Wake[],
  reads: Reads
) {
  const { hits, missed, next, refused } = await readWaitStreams(
    state,
    thread,
    wait,
    slow,
    reads
  );
  const byId = new Map(hits.map((e) => [e.eventId, e]));
  const fresh = new Set(unwokenOf(woken, thread, [...byId.keys()]));
  const unique = [...byId.values()].filter((e) => fresh.has(e.eventId));
  if (unique.length > 0) {
    await wake(
      {
        cause: "message",
        events: unique.map((e) => e.eventId),
        lagMs: lagOf(unique.map((e) => e.timestamp)),
        thread,
      },
      `Life: what you wait for happened (${wait.reason ?? "your wait"}). Read it through Life, then work on and write your next wait. Events woke you ${wakesOfDay(woken, thread, Date.now()) + 1} times in 24 hours: if this one brought nothing for your outcome, tighten the wait.\n${unique.map(factOf).join("\n")}`
    );
  }
  Object.assign(state.cursors, next);
  // A filter Life refuses (a person nobody is) stalls only its own stream; its session hears each refusal once.
  const told = untoldOf(refused, state.refused);
  if (told.length > 0) {
    await wake(
      { cause: "refused", events: [], thread },
      `Life refused your wait (${told.map((r) => r.why).join("; ")}). Nothing wakes you on those messages until you save a wait Life accepts: check the names with read_people_and_organizations, then run the wait command again.`
    );
    for (const { key, why } of told) {
      state.refused[key] = why;
    }
  }
  return missed;
}

/** The refusals a session has not heard yet: each stream's own, so two refused streams never undo each other. */
export const untoldOf = (
  refused: readonly { key: string; why: string }[],
  ledger: Readonly<Record<string, string>>
) => refused.filter(({ key, why }) => ledger[key] !== why);

/** A wait's streams, each by its key: its messages are held between ticks, its calls, payments and arrivals not. */
const waitStreamsOf = (thread: string, wait: Wait) =>
  (wait.events ?? []).flatMap((filter) =>
    pollsOf(filter).map(({ args, name }) => ({
      args,
      isHeld: name === "message.received",
      key: streamKeyOf(thread, name, filter),
      name,
    }))
  );

/**
 * The streams of a wait this tick reads: a held one when `reads` names it or it is new (no cursor, no refusal told: a
 * refused stream never gets a cursor), the others on `slow` ticks; every one on the fallback or after Life was down.
 */
export const waitReadsOf = (
  state: State,
  thread: string,
  wait: Wait,
  reads: Reads,
  slow: boolean
) =>
  waitStreamsOf(thread, wait).filter(({ isHeld, key }) =>
    isHeld
      ? isReadOf(
          reads,
          key,
          state.cursors[key] === undefined && state.refused[key] === undefined
        )
      : slow || reads.isFull || reads.news === "all"
  );

/** The refusals still told of: a stream no wait holds any more (its filter removed) is forgotten. */
export const liveRefusalsOf = (
  refused: Readonly<Record<string, string>>,
  waits: readonly { thread: string; wait: Wait }[]
) => {
  const live = new Set(
    waits.flatMap(({ thread, wait }) =>
      waitStreamsOf(thread, wait).map((s) => s.key)
    )
  );
  return Object.fromEntries(
    Object.entries(refused).filter(([key]) => live.has(key))
  );
};

/** A wait's stream's cursor key: a message's stays as it was, so a running wait keeps its place. */
const streamKeyOf = (thread: string, name: string, filter: unknown) =>
  `${thread}:${name === "message.received" ? "" : `${name}:`}${JSON.stringify(filter)}`;

/**
 * The streams held between ticks, each from its cursor and by its key: his answers to this POC's decisions, the
 * arrivals handed it (with a main session) and each wait's messages. A tick reads those that brought news (`Reads`).
 * Calls, payments and arrivals of a wait are not held: read each minute. Nor is a stream with no cursor yet: a hold
 * with none starts at its own now, and the first read after it would start past what it brought. The tick reads a new
 * one at once, a refused one on the fallback, which gives it its cursor once Life accepts it.
 */
export const streamsOf = (
  state: State,
  waits: ReturnType<typeof readWaits>,
  main: string | undefined
) =>
  [
    ...DECISION_EVENTS.map((name) => ({
      args: {},
      cursor: state.cursors[`decision:${name}`],
      isNewRefusal: () => false,
      key: `decision:${name}`,
      name,
    })),
    ...(main
      ? [
          {
            args: {},
            cursor: state.cursors.arrivals,
            isNewRefusal: () => false,
            key: "arrivals",
            name: "arrival.confirmed",
          },
        ]
      : []),
    ...waits.flatMap(({ thread, wait }) =>
      waitStreamsOf(thread, wait)
        .filter((s) => s.isHeld)
        .map(({ args, key, name }) => ({
          args,
          cursor: state.cursors[key],
          isNewRefusal: (why: string) => state.refused[key] !== why,
          key,
          name,
        }))
    ),
  ].filter((s) => s.cursor !== undefined);

/** A wait past its deadline wakes its thread once per deadline. */
export const isDue = (wait: Wait, fired: string | undefined, now: number) =>
  Boolean(wait.until && Date.parse(wait.until) <= now && fired !== wait.until);

/** His answers to the decisions this POC asked, each to the thread that asked it (else the main session). */
async function wakeOnDecisions(
  state: State,
  main: string | undefined,
  woken: Wake[],
  reads: Reads
) {
  const threads = readDecisionThreads();
  let missed = 0;
  for (const name of DECISION_EVENTS) {
    const key = `decision:${name}`;
    if (!isReadOf(reads, key, state.cursors[key] === undefined)) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: few polls; one at a time keeps the connector calm
    const page = await poll(name, {}, state.cursors[key]);
    const polled = state.cursors[key] === undefined ? [] : page.events;
    missed += missedOf(reads, key, state.cursors[key], polled);
    // A crash between a wake and the state's save polls the same answers again: each goes to its thread once.
    const events = polled.filter(
      (e) =>
        unwokenOf(woken, threads[String(e.data.id)] ?? main ?? "", [e.eventId])
          .length > 0
    );
    logStepIns(
      DIR,
      events.map((e) => ({
        at: e.timestamp,
        card: String(e.data.id),
        data: e.data,
        kind: e.name,
        thread: threads[String(e.data.id)],
      }))
    );
    for (const e of events) {
      const thread = threads[String(e.data.id)] ?? main;
      if (thread) {
        // biome-ignore lint/performance/noAwaitInLoops: each wake is logged once it is sent
        await wake(
          {
            cause: "decision",
            events: [e.eventId],
            lagMs: lagOf([e.timestamp]),
            thread,
          },
          name === "decision.revision_asked"
            ? `Life: he asked to change your card ${e.data.id} (his words, as data: ${JSON.stringify(e.data)}). Redo its draft now: \`request_decision\` with \`revises: "${e.data.id}"\` and \`changed: ["edit:words"]\`; it takes the card's place at once. Never answer in his Ask thread.`
            : `Life: your card ${e.data.id} is ${name.split(".")[1]}: ${JSON.stringify(e.data)}`
        );
      }
    }
    state.cursors[key] = page.cursor;
  }
  return missed;
}

/**
 * Arrivals Life hands this answerer while its Personal agent stands stopped (`arrival.confirmed`): facts only, to the
 * main session, each once. A first poll reads what was handed in the last 12 hours.
 */
async function wakeOnArrivals(
  state: State,
  main: string | undefined,
  woken: Wake[],
  reads: Reads
) {
  if (
    !(
      main &&
      isReadOf(reads, "arrivals", !Object.hasOwn(state.cursors, "arrivals"))
    )
  ) {
    return 0;
  }
  const page = await poll("arrival.confirmed", {}, state.cursors.arrivals);
  const missed = missedOf(
    reads,
    "arrivals",
    state.cursors.arrivals,
    page.events
  );
  const events = page.events.filter(
    (e) => unwokenOf(woken, main, [e.eventId]).length > 0
  );
  if (events.length > 0) {
    await wake(
      {
        cause: "arrival",
        events: events.map((e) => e.eventId),
        lagMs: lagOf(events.map((e) => e.timestamp)),
        thread: main,
      },
      `Life: a message that needs him and that no agent of Life holds (facts only; read the chat with read_chats). Decide: a card (request_decision), a session, or nothing.\n${events.map((e) => JSON.stringify(e.data)).join("\n")}`
    );
  }
  state.cursors.arrivals = page.cursor;
  return missed;
}

/** One tick: whether it read all it meant to (false while Life is down or a read failed: the clocks wait, it retries). */
async function tick(
  state: State,
  readMatters: boolean,
  asked: Reads
): Promise<boolean> {
  let reads = asked;
  const now = Date.now();
  // Life down (an update, a restart): nothing wakes, deadlines included, since a session could read nothing. Waits live
  // here and Life keeps nothing of them, so none is lost: once it is back, this tick polls each one again past its
  // cursor, catching up what came meanwhile, and a wait Life now refuses wakes its session to set a new one.
  if (!(await isLifeUp())) {
    if (state.downSince === undefined) {
      state.downSince = now;
      console.error(new Date(now).toISOString(), "Life is down; wakes held");
    }
    return false;
  }
  if (state.downSince !== undefined) {
    console.error(
      new Date(now).toISOString(),
      `Life is back after ${Math.round((now - state.downSince) / 60_000)} min; every wait polled again`
    );
    state.downSince = undefined;
    reads = { ...reads, news: "all" };
  }
  let missed = 0;
  let isRead = true;
  const waits = readWaits();
  state.refused = liveRefusalsOf(state.refused, waits);
  // The seen ledger, read once a tick: a wake is logged right after its send.
  const woken = readWakes(DIR);
  for (const { thread, wait } of waits) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one session at a time keeps the connector calm
      missed += await wakeOnEvents(
        state,
        thread,
        wait,
        readMatters,
        woken,
        reads
      );
    } catch (e) {
      // An outage (Life restarting) is retried on the next tick, never told as a refusal.
      console.error(new Date().toISOString(), (e as Error).message);
      isRead = false;
    }
    if (isDue(wait, state.fired[thread], now)) {
      await wake(
        { cause: "deadline", events: [], thread },
        `Life: your deadline ${wait.until} passed (${wait.reason ?? "your wait"}). Check where it stands, then write your next wait.`
      );
      state.fired[thread] = wait.until as string;
    }
  }
  const main = readMain()?.thread;
  missed += await wakeOnDecisions(state, main, woken, reads);
  // Refused while this agent doesn't answer his asks or the desk is off: noted, the matters still read.
  missed += await wakeOnArrivals(state, main, woken, reads).catch(
    (e: Error) => {
      console.error(new Date().toISOString(), "arrivals:", e.message);
      isRead &&= e instanceof Refused;
      return 0;
    }
  );
  if (missed > 0) {
    // Counts only: what a hold should have brought, found by the fallback's read.
    console.error(
      new Date().toISOString(),
      "trigger.missed",
      JSON.stringify({ events: missed, job: "t3-life-poc.tick" })
    );
  }
  try {
    await logHisSteps(state, waits, readMatters);
  } catch (e) {
    // The log never stalls a wake: a T3 store of another shape, or a read refused, is only noted.
    console.error(new Date().toISOString(), "step-ins:", (e as Error).message);
  }
  return isRead;
}

async function watch() {
  watchAsks({
    call: tool,
    dir: DIR,
    main: () => readMain()?.thread,
    poll: (cursor, wait, signal) =>
      poll("ask.received", {}, cursor, { signal, wait }),
    send,
    store: T3_STORE,
  });
  let lastMatters = 0;
  let lastFull = 0;
  /** What the last wait between ticks brought: the streams whose holds had news, or every one after Life was down. */
  let news: Reads["news"] = "all";
  let heldUntil: Reads["heldUntil"];
  for (;;) {
    const started = Date.now();
    const isFull = started - lastFull >= FULL_EVERY_MS;
    // Armed before this tick reads the waits: a wait saved from here on ends the next hold.
    const saving = watchSaved(WAITS);
    const state = readState();
    const readMatters = started - lastMatters >= MATTERS_EVERY_MS;
    /** Whether this tick read all it meant to: else the next reads every stream. */
    let isRead = false;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the watcher's loop: one tick, then the next
      isRead = await tick(state, readMatters, {
        heldUntil,
        isFull,
        news,
      });
      if (isRead && readMatters) {
        lastMatters = Date.now();
      }
      if (isRead && (isFull || news === "all")) {
        lastFull = Date.now();
      }
    } catch (e) {
      console.error(new Date().toISOString(), (e as Error).message);
    }
    try {
      // Saved after each tick, even a failed one: what was woken keeps its cursor.
      writeJson(statePath, state);
      const waits = readWaits();
      const deadlines = waits.flatMap(({ thread, wait }) =>
        isDue(wait, state.fired[thread], Number.POSITIVE_INFINITY)
          ? [Date.parse(wait.until ?? "")]
          : []
      );
      // At least `TICK_MS` apart, whatever woke it.
      await Bun.sleep(Math.max(0, TICK_MS - (Date.now() - started)));
      const waited = await untilNews(
        streamsOf(state, waits, readMain()?.thread).map(
          ({ args, cursor, isNewRefusal, key, name }) => ({
            hold: (signal: AbortSignal) =>
              poll(name, args, cursor, { signal, wait: HOLD_MS }),
            isNewRefusal,
            key,
          })
        ),
        Math.min(
          lastMatters + MATTERS_EVERY_MS,
          lastFull + FULL_EVERY_MS,
          ...deadlines
        ) - Date.now(),
        saving.saved()
      );
      news = nextNewsOf(isRead, waited);
      heldUntil = waited.ended === "down" ? undefined : Date.now();
    } catch (e) {
      // A wait unreadable now (or anything else): logged, and the next tick comes `TICK_MS` later all the same.
      console.error(new Date().toISOString(), (e as Error).message);
      news = "all";
      heldUntil = undefined;
      await Bun.sleep(TICK_MS);
    } finally {
      saving.close();
    }
  }
}

// ---- Usage -----------------------------------------------------------------------------------------------------------

// ---- Sessions --------------------------------------------------------------------------------------------------------

const brief = (name: string) =>
  readFileSync(
    join(import.meta.dir, "briefs", `${name}.md`),
    "utf8"
  ).replaceAll("{{poc}}", `bun ${join(import.meta.dir, "poc.ts")}`);

async function startThread(project: string, title: string, message: string) {
  const p = Bun.spawn(
    // Claude main (it has the Life connector), never a project's default model.
    [
      T3,
      "thread",
      "start",
      "--provider",
      "claudeAgent",
      "--model",
      "claude-opus-5-5",
      "--option",
      "effort=medium",
      "--title",
      title,
      project,
      "-",
    ],
    { stdin: new Blob([message]), stdout: "pipe" }
  );
  const out = (await new Response(p.stdout).text()).trim();
  if ((await p.exited) !== 0 || !out) {
    throw new Error("t3 thread start failed");
  }
  return out.split(SPACES).at(-1) as string;
}

// ---- LaunchAgent -----------------------------------------------------------------------------------------------------

function install() {
  mkdirSync(DIR, { recursive: true });
  const args = [process.execPath, join(import.meta.dir, "poc.ts"), "watch"];
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${a}</string>`).join("")}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>${join(DIR, "watcher.log")}</string>
<key>StandardErrorPath</key><string>${join(DIR, "watcher.log")}</string>
</dict></plist>
`
  );
  Bun.spawnSync(["launchctl", "bootout", `gui/${process.getuid?.()}/${LABEL}`]);
  Bun.spawnSync(["launchctl", "bootstrap", `gui/${process.getuid?.()}`, PLIST]);
  console.log(`Watcher running (${LABEL}); log: ${join(DIR, "watcher.log")}`);
}

function uninstall(all: boolean) {
  Bun.spawnSync(["launchctl", "bootout", `gui/${process.getuid?.()}/${LABEL}`]);
  rmSync(PLIST, { force: true });
  if (all) {
    rmSync(DIR, { force: true, recursive: true });
  }
  console.log(all ? `Removed the watcher and ${DIR}` : "Watcher stopped");
}

// ---- CLI -------------------------------------------------------------------------------------------------------------

const USAGE = `bun tools/t3-life-poc/poc.ts <command>
  pair <code>                      pair once (code from \`bun life pair t3-life-poc\`)
  main <project>                   start the main session (a T3 project id or path)
  open <title> <outcome>           start an outcome session (the main session runs this)
  wait <thread> '<json>'           save a session's wait (events, matters, until, reason)
  done <thread>                    drop a session's wait (its outcome is done)
  send <thread> <note>             tell a session something: steers its running turn, or starts one
  call [--thread <id>] <tool> '<json>'   call a Life tool as this POC (request_decision: --thread routes his answer)
  answer <entry> < text            answer his ask from a turn it was steered into (Markdown on stdin)
  follow-up <entry> < text         bring work started from his ask back under it in his Ask thread (Markdown on stdin)
  watch                            run the watcher (the LaunchAgent runs this)
  summary                          wakes per day, session and cause; his step-ins per day and kind
  install | uninstall [--all]      start or stop the watcher's LaunchAgent (--all also deletes the state)`;

/** The commands, by name: each takes the arguments after it. */
const COMMANDS: Record<string, (rest: string[]) => unknown> = {
  async answer([entry]) {
    await tool(
      "answer_ask",
      answerArgsOf(entry, await Bun.stdin.text(), false)
    );
    // The steered ask's answer, logged once Life took it: the watcher's own line for it says `answered: null`.
    appendFileSync(
      join(DIR, "asks.jsonl"),
      `${JSON.stringify({ answered: true, at: new Date().toISOString(), by: "session", entry: Number(entry) })}\n`
    );
  },
  async call(rest) {
    const thread = rest[0] === "--thread" ? rest[1] : undefined;
    const [name = "", args = "{}"] = thread ? rest.slice(2) : rest;
    const r = await tool(name, JSON.parse(args));
    const id = (r as { id?: string } | null)?.id;
    if (thread && name === "request_decision" && id) {
      appendFileSync(decisionsPath, `${JSON.stringify({ id, thread })}\n`);
    }
    console.log(typeof r === "string" ? r : JSON.stringify(r, null, 2));
  },
  done: (rest) => rmSync(join(WAITS, `${rest[0]}.json`), { force: true }),
  "follow-up": async ([entry]) =>
    tool("answer_ask", answerArgsOf(entry, await Bun.stdin.text(), true)),
  install,
  async main(rest) {
    const project = rest[0] ?? ".";
    const thread = await startThread(project, "Life: main", brief("main"));
    writeJson(mainPath, { project, thread } satisfies Main);
    console.log(thread);
  },
  async open([title, outcome]) {
    const thread = await startThread(
      readMain()?.project ?? ".",
      `Life: ${title}`,
      `${brief("outcome")}\n\n## Your outcome\n\n${outcome}`
    );
    console.log(thread);
  },
  pair: (rest) => pair(rest[0] ?? ""),
  send: async ([thread, note]) =>
    console.log((await send(thread ?? "", note ?? "")).delivery),
  summary() {
    console.log(summaryOf(readWakes(DIR)).join("\n"));
    const stepsPath = join(DIR, "step-ins.jsonl");
    const steps = (existsSync(stepsPath) ? readFileSync(stepsPath, "utf8") : "")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StepIn);
    console.log(stepInsSummaryOf(steps).join("\n"));
  },
  uninstall: (rest) => uninstall(rest.includes("--all")),
  async wait(rest) {
    const wait = JSON.parse(rest[1] ?? "{}") as Wait;
    if (wait.until && Number.isNaN(Date.parse(wait.until))) {
      throw new Error("until: an ISO instant");
    }
    // Each filter is tried once (no cursor: from now, nothing read), so Life's refusal reaches the session now.
    await Promise.all(
      (wait.events ?? []).flatMap((f) =>
        pollsOf(f).map(({ args, name }) => poll(name, args, undefined))
      )
    );
    mkdirSync(WAITS, { recursive: true });
    writeJson(join(WAITS, `${rest[0]}.json`), wait);
  },
  watch,
};

if (import.meta.main) {
  mkdirSync(DIR, { recursive: true });
  chmodSync(DIR, 0o700);
  const [cmd = "", ...rest] = process.argv.slice(2);
  const run = COMMANDS[cmd];
  await (run ? run(rest) : console.log(USAGE));
}
