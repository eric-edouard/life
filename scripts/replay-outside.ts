// `bun scripts/replay-outside.ts <agent>`: an outside agent on his matters replay (docs/operations.md, "The replay"),
// the command `scripts/replay.ts --run --agent <agent>=…` runs per event. It keeps the arrivals in the copy and wakes
// the agent once the replay clock has moved `LIFE_REPLAY_WAKE_HOURS` (3) past its last wake, on his answers, or at the
// window's end, with one wake text for every agent. The agent reaches his Life only through the copy's connector
// (`LIFE_REPLAY_MCP_URL`, its own token), on the model and hosts Life's pi agents run (`piRouteOf`), every model call
// through a loopback pass-through to OpenRouter that sets Life's routing (`routingOf`: those hosts only, no data
// kept), whatever the agent asked. It gets only `cliEnv()` and its own variables. Each wake is kept as a pointer to the
// agent's own session (`wakes.jsonl` in the copy: agent, instant, arrivals, session id and path, cost off the key's
// usage), read back by the run's decision log.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, readJson, writeJson } from "@life/server/src/core/files";
import { cliEnv } from "@life/server/src/core/platform";
import { WakePointer } from "@life/server/src/core/replay";
import { piRouteOf } from "@life/server/src/models/llm";
import { routingOf } from "@life/server/src/models/routers";
import type { ReplayEvent } from "./replay";
import { latestHermesSession } from "./replay-log";

/** The pass-through's own path prefix, dropped before OpenRouter's. */
const V1 = /^\/v1/;
const OPENROUTER = "https://openrouter.ai/api/v1";
/** The key the replay's outside agents spend: development work's own, capped, never Life's agents' key. */
export const KEY_ITEM = "op://Agents/OpenRouter work-on-code/credential";

type Arrival = Extract<ReplayEvent, { kind: "arrival" }>;
type Answers = Extract<ReplayEvent, { kind: "answers" }>;
/** What an agent has not been woken on yet, and its last wake (none before its first event). */
export interface Pending {
  arrivals: Arrival[];
  lastWake?: string;
}
/** One wake: its instant, the arrivals since the last, his answers when they came. */
export interface Wake {
  answers?: Answers["answers"];
  arrivals: Arrival[];
  at: string;
}

/**
 * The agent's pending state after `e`, and the wake it brings: his answers and the window's end wake at once,
 * arrivals once `hours` have passed since the last wake (the first event starts the count). Pure.
 */
// ponytail: wakes on a fixed cadence; an agent's own schedule (Hermes cron, Rakazo routines) would need its scheduler on the replay clock.
export function wakeOf(
  p: Pending,
  e: ReplayEvent,
  hours: number
): { pending: Pending; wake?: Wake } {
  const arrivals = e.kind === "arrival" ? [...p.arrivals, e] : p.arrivals;
  const since = p.lastWake ?? e.at;
  const isDue =
    e.kind !== "arrival" ||
    Date.parse(e.at) - Date.parse(since) >= hours * 3_600_000;
  if (!isDue) {
    return { pending: { arrivals, lastWake: since } };
  }
  return {
    pending: { arrivals: [], lastWake: e.at },
    wake: {
      arrivals,
      at: e.at,
      ...(e.kind === "answers" ? { answers: e.answers } : {}),
    },
  };
}

/** The one text every outside agent is woken with: the instant, what arrived (facts, never words), his answers. Pure. */
export function wakeTextOf(w: Wake) {
  const lines = w.arrivals.map(
    (a) =>
      `- ${a.at} ${a.source} (${a.id})${a.people.length ? `, with ${a.people.join(", ")}` : ""}`
  );
  return [
    `It is ${w.at}. You are the owner's assistant, working through Life, his memory (the life tools): read what you need there, and act only through its tools.`,
    "Your job: move his matters forward. Draft what he would send for his tap (request_decision with the draft), mark to-do items done, close matters that are finished (correct_memory, outdated, with the matter). Cite the ids you rely on.",
    lines.length
      ? `New in his Life since your last look:\n${lines.join("\n")}`
      : "Nothing new arrived since your last look.",
    w.answers
      ? `His answers on how to handle his matters (act: handle, prepare, tell or out; when; grouping), by matter key:\n${JSON.stringify(w.answers)}`
      : "",
    "When nothing needs doing, reply only [SILENT].",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** An OpenRouter request body on Life's pi route: its model, its hosts only, no data kept, whatever it asked. Pure. */
export function onLifeRoute(
  body: Record<string, unknown>,
  route = piRouteOf()
): Record<string, unknown> {
  return {
    ...body,
    model: route.model,
    provider: routingOf(route.hosts),
    reasoning: { effort: route.effort },
  };
}

/** A loopback pass-through to OpenRouter that puts every request on `onLifeRoute`, for the length of `run`. */
async function throughLifeRoute<T>(run: (url: string) => Promise<T>) {
  const server = Bun.serve({
    async fetch(req) {
      const path = new URL(req.url).pathname.replace(V1, "");
      const isJson = req.method === "POST";
      const body = isJson
        ? JSON.stringify(onLifeRoute(await req.json()))
        : undefined;
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.delete("content-length");
      return fetch(`${OPENROUTER}${path}`, {
        body,
        headers,
        method: req.method,
      });
    },
    hostname: "127.0.0.1",
    idleTimeout: 255,
    port: 0,
  });
  try {
    return await run(`http://127.0.0.1:${server.port}/v1`);
  } finally {
    server.stop(true);
  }
}

/** What the key has spent so far, in dollars. */
export async function spentOf(key: string) {
  const r = await fetch(`${OPENROUTER}/key`, {
    headers: { authorization: `Bearer ${key}` },
  });
  return ((await r.json()) as { data: { usage: number } }).data.usage;
}

/** Hermes Agent, one-shot, its home in the copy (its own memory lasts the run), only the life tools: its session. */
async function runHermes(
  text: string,
  env: Record<string, string>,
  dir: string
) {
  const home = join(dir, "hermes.home");
  const { model } = piRouteOf();
  mkdirSync(home, { recursive: true });
  // Written each wake: the copy's connector moves to a new port each morning.
  writeFileSync(
    join(home, "config.yaml"),
    `${JSON.stringify({
      mcp_servers: {
        life: {
          headers: { Authorization: `Bearer ${env.LIFE_REPLAY_MCP_TOKEN}` },
          url: env.LIFE_REPLAY_MCP_URL,
        },
      },
      model: { default: model, provider: "openrouter" },
    })}\n`
  );
  // Its answer is read back from its session; what it says on stderr goes to the agent's log.
  await Bun.$`hermes -z ${text} -m ${model} --provider openrouter -t life > /dev/null`.env(
    { ...env, HERMES_HOME: home, HERMES_YOLO_MODE: "1" }
  );
  return { path: join(home, "state.db"), session: latestHermesSession(home) };
}

/** The outside agents, each from its own CLI, each returning the session it wrote. */
const AGENTS: Record<
  string,
  (
    text: string,
    env: Record<string, string>,
    dir: string
  ) => Promise<{ path: string; session: string }>
> = { hermes: runHermes };

if (import.meta.main) {
  const name = process.argv[2] ?? "";
  const run = AGENTS[name];
  if (!run) {
    throw new Error(
      `no outside agent ${name} (${Object.keys(AGENTS).join(", ")})`
    );
  }
  const env = process.env as Record<string, string | undefined>;
  const dir = env.LIFE_MACHINE_DIR ?? "";
  if (!(env.LIFE_REPLAY_CLOCK && dir && env.LIFE_REPLAY_MCP_URL)) {
    throw new Error("run by scripts/replay.ts --run only");
  }
  const event = JSON.parse(await Bun.stdin.text()) as ReplayEvent;
  const file = join(dir, `${name}.pending.json`);
  const { pending, wake } = wakeOf(
    readJson<Pending>(file) ?? { arrivals: [] },
    event,
    Number(env.LIFE_REPLAY_WAKE_HOURS ?? 3)
  );
  writeJson(file, pending);
  if (wake) {
    const key = (await Bun.$`op read ${KEY_ITEM}`.text()).trim();
    const before = await spentOf(key);
    const session = await throughLifeRoute((url) =>
      run(
        wakeTextOf(wake),
        {
          ...(cliEnv() as Record<string, string>),
          LIFE_REPLAY_MCP_TOKEN: env.LIFE_REPLAY_MCP_TOKEN ?? "",
          LIFE_REPLAY_MCP_URL: env.LIFE_REPLAY_MCP_URL ?? "",
          OPENROUTER_API_KEY: key,
          OPENROUTER_BASE_URL: url,
        },
        dir
      )
    );
    appendJsonl(join(dir, "wakes.jsonl"), WakePointer, [
      {
        agent: name,
        arrivals: wake.arrivals.map((a) => a.id),
        at: wake.at,
        dollars: (await spentOf(key)) - before,
        ...session,
      },
    ]);
  }
}
