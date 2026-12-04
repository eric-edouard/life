// Proof of concept: not part of Life, owner-only: his working system until he says otherwise. See README.md.
// T3 sessions do the work; Life's connector supplies reads and events; this script (no model) wakes sessions.

import { createHash, randomBytes } from "node:crypto";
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
import { answerArgsOf, Refused, watchAsks } from "./asks";
import { factOf, pollsOf } from "./event-routes";
import {
  holdChangesOf,
  logStepIns,
  readHisMessages,
  type StepIn,
  stepInsSummaryOf,
} from "./step-ins";
import { sendToThread } from "./t3-send";
import { readWakes, summaryOf, type Wake, wakesOfDay } from "./wakes";

const HOME = homedir();
const DIR =
  process.env.T3_LIFE_POC_DIR ??
  join(HOME, "Library/Application Support/t3-life-poc");
const WAITS = join(DIR, "waits");
const LIFE = process.env.LIFE_URL ?? "http://127.0.0.1:46200";
const T3 = process.env.T3_BIN ?? join(HOME, ".local/bin/t3");
/** T3's own store, read-only: who wrote each message (as Life's T3 seat reads it, #2073). */
const T3_HOME = process.env.T3CODE_HOME ?? join(HOME, ".t3");
const T3_STORE = join(T3_HOME, "userdata/statev2.sqlite");
const LABEL = "com.t3-life-poc.watcher";
const PLIST = join(HOME, "Library/LaunchAgents", `${LABEL}.plist`);
const REDIRECT = "http://127.0.0.1/t3-life-poc";
const TICK_MS = 5000;
const MATTERS_EVERY_MS = 60_000;
/** The matters batch goes once the stream has been quiet this long… */
export const QUIET_MS = 3 * 60_000;
/** …and never sooner than this after the last one. */
export const MAIN_EVERY_MS = 10 * 60_000;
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

/** The watcher's own memory: cursors, what it already woke, the matters it has seen. */
export interface State {
  /** A poll's cursor, by thread and filter, or by decision event name. */
  cursors: Record<string, string>;
  /** Since when Life has not answered: no session is woken until it is back. */
  downSince?: number;
  /** Thread → the `until` it was already woken for. */
  fired: Record<string, string>;
  /** Matter → since when he holds it ("I'm handling it"), for the matters sessions own. */
  held: Record<string, string>;
  lastMainAt?: number;
  matters: Record<string, string>;
  mattersVersion?: string;
  pending: Record<string, { at: number; line: string }>;
  /** Thread → the refusal it was already told of (its filters and Life's reason). */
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

const readJson = <T>(path: string, fallback: T): T =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;

const writeJson = (path: string, value: unknown) => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
};

const statePath = join(DIR, "state.json");
const readState = (): State => ({
  cursors: {},
  fired: {},
  held: {},
  matters: {},
  pending: {},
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

// ---- Life's connector ------------------------------------------------------------------------------------------------

interface Auth {
  access?: string;
  client: string;
  expires?: number;
  refresh: string;
  resource: string;
}
const authPath = join(DIR, "auth.json");

/** The issuer's endpoints, reached on this Mac (the public origin's paths, served locally too). */
async function issuer() {
  const meta = (await (
    await fetch(`${LIFE}/.well-known/oauth-protected-resource/mcp`)
  ).json()) as { authorization_servers: string[]; resource: string };
  const path = new URL(meta.authorization_servers[0] as string).pathname;
  return { base: `${LIFE}${path}/oauth2`, resource: meta.resource };
}

async function saveTokens(res: Response, client: string, resource: string) {
  const t = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
  };
  if (!(t.access_token && t.refresh_token)) {
    throw new Error(`Life refused the token: ${JSON.stringify(t)}`);
  }
  const auth: Auth = {
    access: t.access_token,
    client,
    expires: Date.now() + (t.expires_in ?? 3600) * 1000 - 60_000,
    refresh: t.refresh_token,
    resource,
  };
  writeJson(authPath, auth);
  return auth;
}

/** Pairs this POC once, with a code from `bun life pair <agent>`: register, approve with the code, swap for tokens. */
async function pair(code: string) {
  const { base, resource } = await issuer();
  const reg = (await (
    await fetch(`${base}/register`, {
      body: JSON.stringify({
        client_name: "T3 Life POC",
        redirect_uris: [REDIRECT],
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  ).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const form = new URLSearchParams({
    client_id: reg.client_id,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    pairing: code,
    redirect_uri: REDIRECT,
    resource,
    response_type: "code",
  });
  const approved = await fetch(`${base}/authorize`, {
    body: form,
    method: "POST",
    redirect: "manual",
  });
  const back = approved.headers.get("location");
  const got = back ? new URL(back).searchParams.get("code") : null;
  if (!got) {
    throw new Error(
      `Pairing refused (${approved.status}): wrong or expired code`
    );
  }
  await saveTokens(
    await fetch(`${base}/token`, {
      body: new URLSearchParams({
        client_id: reg.client_id,
        code: got,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT,
        resource,
      }),
      method: "POST",
    }),
    reg.client_id,
    resource
  );
  console.log(`Paired. Tokens in ${authPath}`);
}

async function accessToken() {
  const auth = readJson<Auth | null>(authPath, null);
  if (!auth) {
    throw new Error(
      "Not paired: run `bun tools/t3-life-poc/poc.ts pair <code>`"
    );
  }
  if (auth.access && (auth.expires ?? 0) > Date.now()) {
    return auth.access;
  }
  const { base } = await issuer();
  const fresh = await saveTokens(
    await fetch(`${base}/token`, {
      body: new URLSearchParams({
        client_id: auth.client,
        grant_type: "refresh_token",
        refresh_token: auth.refresh,
      }),
      method: "POST",
    }),
    auth.client,
    auth.resource
  );
  return fresh.access as string;
}

const INVALID_PARAMS = -32_602;

/** One JSON-RPC request to the connector's /mcp; an SSE answer is read for its one message. */
async function rpc(method: string, params: unknown) {
  const res = await fetch(`${LIFE}/mcp`, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${await accessToken()}`,
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    method: "POST",
  });
  const body = await res.text();
  const json = body.startsWith("{")
    ? body
    : (body
        .split("\n")
        .find((l) => l.startsWith("data:"))
        ?.slice(5) ?? "{}");
  const msg = JSON.parse(json) as {
    error?: { code: number; message: string };
    result?: unknown;
  };
  if (msg.error?.code === INVALID_PARAMS) {
    throw new Refused(`${method}: ${msg.error.message}`);
  }
  if (msg.error || !res.ok) {
    throw new Error(`${method}: ${msg.error?.message ?? res.status}`);
  }
  return msg.result;
}

/** A tool's answer, parsed when it is JSON. */
async function tool(name: string, args: Record<string, unknown>) {
  const r = (await rpc("tools/call", { arguments: args, name })) as {
    content: { text?: string }[];
    isError?: boolean;
  };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  if (r.isError) {
    // "Not done: …" is Life's own refusal; anything else (its desk unreachable while it restarts) an outage.
    throw new (text.startsWith("Not done") ? Refused : Error)(
      `${name}: ${text}`
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

interface Polled {
  cursor: string;
  events: {
    data: Record<string, unknown>;
    eventId: string;
    name: string;
    timestamp: string;
  }[];
  hasMore: boolean;
}
const poll = (name: string, args: unknown, cursor: string | undefined) =>
  rpc("events/poll", {
    arguments: args ?? {},
    cursor: cursor ?? null,
    name,
  }) as Promise<Polled>;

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
  if (!readMatters) {
    return;
  }
  const owned = [...new Set(waits.flatMap((w) => w.wait.matters ?? []))];
  const now: Record<string, string | undefined> = {};
  for (const id of owned) {
    // A matter a re-group retired ("No matter …") is skipped alone; the session's own wake tells it nothing new.
    // biome-ignore lint/performance/noAwaitInLoops: few matters; one at a time keeps the connector calm
    const m = (await tool("read_matter", { id }).catch(() => null)) as {
      ownerHoldsSince?: string;
    } | null;
    if (m) {
      now[id] = m.ownerHoldsSince;
    }
  }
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
 * Each wait's filters, past their own cursors; a match wakes its thread, with every match in one message. Messages poll
 * every tick; calls, payments and arrivals (minutes after the fact, each read looking back days) only on `slow` ones.
 */
async function wakeOnEvents(
  state: State,
  thread: string,
  wait: Wait,
  slow: boolean
) {
  const hits: Polled["events"] = [];
  const next: Record<string, string> = {};
  for (const filter of wait.events ?? []) {
    for (const { args, name } of pollsOf(filter)) {
      if (name === "message.received" || slow) {
        // A message's key stays as it was, so a running wait keeps its place.
        const key = `${thread}:${name === "message.received" ? "" : `${name}:`}${JSON.stringify(filter)}`;
        // biome-ignore lint/performance/noAwaitInLoops: one poll at a time keeps the connector calm
        const read = await pollPast(name, args, state.cursors[key]);
        hits.push(...read.events);
        // A first poll that could not read returns no cursor: the next one starts again.
        if (read.cursor) {
          next[key] = read.cursor;
        }
      }
    }
  }
  const unique = [...new Map(hits.map((e) => [e.eventId, e])).values()];
  if (unique.length > 0) {
    await wake(
      {
        cause: "message",
        events: unique.map((e) => e.eventId),
        lagMs: lagOf(unique.map((e) => e.timestamp)),
        thread,
      },
      `Life: what you wait for happened (${wait.reason ?? "your wait"}). Read it through Life, then work on and write your next wait. Events woke you ${wakesOfDay(readWakes(DIR), thread, Date.now()) + 1} times in 24 hours: if this one brought nothing for your outcome, tighten the wait.\n${unique.map(factOf).join("\n")}`
    );
  }
  Object.assign(state.cursors, next);
}

/** A wait past its deadline wakes its thread once per deadline. */
export const isDue = (wait: Wait, fired: string | undefined, now: number) =>
  Boolean(wait.until && Date.parse(wait.until) <= now && fired !== wait.until);

/** His answers to the decisions this POC asked, each to the thread that asked it (else the main session). */
async function wakeOnDecisions(state: State, main: string | undefined) {
  const threads = readDecisionThreads();
  for (const name of DECISION_EVENTS) {
    const key = `decision:${name}`;
    // biome-ignore lint/performance/noAwaitInLoops: few polls; one at a time keeps the connector calm
    const page = await poll(name, {}, state.cursors[key]);
    const events = state.cursors[key] === undefined ? [] : page.events;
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
}

interface Matter {
  /** The desk agent holding it: Life's own agent works it, so no session does. */
  agent?: unknown;
  id: string;
  lastStepAt?: string;
  name: string;
  newestOpenStep?: string;
  status: string;
}

/** A matter's fingerprint: what changes when it moves. */
const markOf = (m: Matter) =>
  `${m.status}|${m.newestOpenStep ?? ""}|${m.lastStepAt ?? ""}`;

/** New or changed matters no wait and no desk agent covers, added to the batch (`pending`) with when each last moved. */
export function collectMatters(
  state: State,
  matters: Matter[],
  covered: Set<string>,
  now: number
) {
  const seenBefore = Object.keys(state.matters).length > 0;
  for (const m of matters) {
    const mark = markOf(m);
    const old = state.matters[m.id];
    state.matters[m.id] = mark;
    if (seenBefore && old !== mark && !covered.has(m.id) && !m.agent) {
      state.pending[m.id] = {
        at: now,
        line: `- ${old ? "changed" : "new"}: ${m.name} (${m.id}, ${m.status})`,
      };
    }
  }
}

/** Whether the batch goes now: quiet for `QUIET_MS`, and `MAIN_EVERY_MS` since the last. */
export const isBatchDue = (state: State, now: number) => {
  const times = Object.values(state.pending).map((p) => p.at);
  return (
    times.length > 0 &&
    now - Math.max(...times) >= QUIET_MS &&
    now - (state.lastMainAt ?? 0) >= MAIN_EVERY_MS
  );
};

async function wakeMainOnMatters(
  state: State,
  main: string | undefined,
  covered: Set<string>,
  now: number,
  readMatters: boolean
) {
  if (readMatters) {
    const r = (await tool("read_matters", {
      state: "open",
      ...(state.mattersVersion ? { ifNot: state.mattersVersion } : {}),
    })) as { matters?: Matter[]; unchanged?: boolean; version: string };
    if (!r.unchanged && r.matters) {
      collectMatters(state, r.matters, covered, now);
    }
    state.mattersVersion = r.version;
  }
  if (main && isBatchDue(state, now)) {
    const ids = Object.keys(state.pending);
    await wake(
      { cause: "matters", events: ids, thread: main },
      `Life: matters new or changed that no session covers. Read them (read_matter), then open, reuse or ignore.\n${Object.values(
        state.pending
      )
        .map((p) => p.line)
        .join("\n")}`
    );
    state.pending = {};
    state.lastMainAt = now;
  }
}

/** Whether Life answers at all: its connector's public metadata, no token. */
const isLifeUp = () =>
  fetch(`${LIFE}/.well-known/oauth-protected-resource/mcp`, {
    signal: AbortSignal.timeout(5000),
  }).then(
    (r) => r.ok,
    () => false
  );

async function tick(state: State, readMatters: boolean) {
  const now = Date.now();
  // Life down (an update, a restart): nothing wakes, deadlines included, since a session could read nothing. Waits live
  // here and Life keeps nothing of them, so none is lost: once it is back, this tick polls each one again past its
  // cursor, catching up what came meanwhile, and a wait Life now refuses wakes its session to set a new one.
  if (!(await isLifeUp())) {
    if (state.downSince === undefined) {
      state.downSince = now;
      console.error(new Date(now).toISOString(), "Life is down; wakes held");
    }
    return;
  }
  if (state.downSince !== undefined) {
    console.error(
      new Date(now).toISOString(),
      `Life is back after ${Math.round((now - state.downSince) / 60_000)} min; every wait polled again`
    );
    state.downSince = undefined;
  }
  const waits = readWaits();
  for (const { thread, wait } of waits) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one session at a time keeps the connector calm
      await wakeOnEvents(state, thread, wait, readMatters);
    } catch (e) {
      const why = (e as Error).message;
      const key = `${JSON.stringify(wait.events)} ${why}`;
      // An outage (Life restarting) is retried on the next tick, never told as a refusal.
      if (!(e instanceof Refused)) {
        console.error(new Date().toISOString(), why);
      } else if (state.refused[thread] !== key) {
        // A filter Life refuses (a person nobody is) stalls only its own wait; its session hears it once.
        await wake(
          { cause: "refused", events: [], thread },
          `Life refused your wait (${why}). Nothing wakes you on messages until you save a wait Life accepts: check the names with read_people_and_organizations, then run the wait command again.`
        );
        state.refused[thread] = key;
      }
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
  await wakeOnDecisions(state, main);
  const covered = new Set(waits.flatMap((w) => w.wait.matters ?? []));
  await wakeMainOnMatters(state, main, covered, now, readMatters);
  try {
    await logHisSteps(state, waits, readMatters);
  } catch (e) {
    // The log never stalls a wake: a T3 store of another shape, or a read refused, is only noted.
    console.error(new Date().toISOString(), "step-ins:", (e as Error).message);
  }
}

async function watch() {
  watchAsks({
    call: tool,
    dir: DIR,
    main: () => readMain()?.thread,
    poll: () => poll("ask.received", {}, undefined),
    send,
    store: T3_STORE,
  });
  let lastMatters = 0;
  for (;;) {
    const state = readState();
    const readMatters = Date.now() - lastMatters >= MATTERS_EVERY_MS;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the watcher's loop: one tick, then the next
      await tick(state, readMatters);
      if (readMatters) {
        lastMatters = Date.now();
      }
    } catch (e) {
      console.error(new Date().toISOString(), (e as Error).message);
    }
    // Saved after each tick, even a failed one: what was woken keeps its cursor.
    writeJson(statePath, state);
    await Bun.sleep(TICK_MS);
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
    const [name, args] = thread ? rest.slice(2) : rest;
    const r = await tool(name ?? "", JSON.parse(args ?? "{}"));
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
