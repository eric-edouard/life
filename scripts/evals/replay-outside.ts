// `bun scripts/evals/replay-outside.ts <agent>`: an outside agent on his matters replay (docs/operations.md, "The replay"),
// the command `scripts/evals/replay.ts --run --agent <agent>=…` runs per event. It keeps the arrivals in the copy and wakes
// the agent once the replay clock has moved `LIFE_REPLAY_WAKE_HOURS` (3) past its last wake, on his answers, or at the
// window's end, with one wake text for every agent. The agent holds no key and no token: for the wake, one loopback
// pass-through on a fixed port (`PASS_PORT`, so an agent in Docker is set up once) serves `/mcp`, the copy's connector
// (`LIFE_REPLAY_MCP_URL`, the agent's own token added), and `/v1`, OpenRouter on the model and hosts Life's pi agents
// run (`piRouteOf`, `routingOf`: those hosts only, no data kept, the capped key added), whatever the agent asked. It
// gets only `cliEnv()` and its own variables. Each wake is kept as a pointer to the agent's own session (`wakes.jsonl`
// in the copy: agent, instant, arrivals, session id and path, cost off the key's usage), read back by the run's
// decision log.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { exec, execOk } from "@life/server/src/core/proc";
import {
  piRouteOf,
  routingOf,
  readOpenRouterRoute,
} from "@life/server/src/models/runtime-auth";
import { z } from "zod";

import { cliEnv } from "../../apps/server/src/core/cli-env";
import { readJson, writeJson } from "../../apps/server/src/core/files";
import { appendJsonl } from "../../apps/server/src/core/jsonl";
import { WakePointer } from "../../apps/server/src/core/replay-wake";
import { parseScriptArgs } from "../shared/script-cli";
import type { ReplayEvent } from "./replay";
import { latestHermesSession, Row } from "./replay-log";

/** The pass-through's model prefix, dropped before OpenRouter's path. */
const V1 = /^\/v1(?=\/|$)/u;
/** The pass-through's fixed loopback port: Rakazo's `.env` names it (`RAKAZO_LOCAL_MODELS_URL`, its MCP's endpoint). */
const PASS_PORT = 8791;
/** Rakazo's web address on this Mac, and its bot for the replay (docs/operations.md, "The replay"). */
const RAKAZO_URL = "http://127.0.0.1:5173";
const RAKAZO_BOT = "life";
/** Rakazo's worker container, where its pi sessions are written (`PI_SESSION_RECORDING`). */
const RAKAZO_WORKER = "rakazo-worker-1";
const OPENROUTER = "https://openrouter.ai/api/v1";
/** The key the replay's outside agents spend: development work's own, capped, never Life's agents' key. */
export const KEY_ITEM = "op://Agents/OpenRouter work-on-code/credential";
const RAKAZO_ITEM = "op://Agents/Rakazo replay";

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
    "Your job: move his matters forward. Draft what he would send for his tap (submit_request_for_owner with the draft), mark to-do items done, close matters that are finished (correct_memory, outdated, with the matter). Cite the ids you rely on.",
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
  const { models: _models, route: _route, ...request } = body;
  return {
    ...request,
    model: route.model,
    provider: routingOf(route.hosts),
    reasoning: { effort: route.effort },
  };
}

/** Rakazo's line telling its model the real present (`formatCurrentTimeInstruction`), with or without his zone. */
const REAL_NOW = /Current date and time[^"\\]*?\(UTC\)\./gu;

/** A model request's text with the runtime's real present replaced by the wake's replay instant. Pure. */
export function atReplayInstant(body: string, at: string) {
  return body.replace(REAL_NOW, `Current date and time: ${at} (UTC).`);
}

/**
 * The wake's loopback pass-through, for the length of `run`: `/mcp` to the copy's connector with the agent's token,
 * `/v1` to OpenRouter on `onLifeRoute` with the key, at the wake's instant. Whatever the agent sends as its own
 * credentials is replaced.
 */
export async function throughPass<T>(
  to: { at: string; key: string; mcpToken: string; mcpUrl: string },
  run: (url: string) => Promise<T>,
  {
    openRouter = OPENROUTER,
    port = PASS_PORT,
    resolveRoute = readOpenRouterRoute,
  } = {}
) {
  const server = Bun.serve({
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const isModel = V1.test(path);
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.delete("content-length");
      headers.set("authorization", `Bearer ${isModel ? to.key : to.mcpToken}`);
      if (!(isModel || path === "/mcp")) {
        return new Response("not found", { status: 404 });
      }
      if (!isModel) {
        // A call cut off mid-way (a stopped turn, a connector restarting) answers 502, never fails the wake.
        return await fetch(to.mcpUrl, {
          body: req.body,
          headers,
          method: req.method,
        }).catch(() => new Response("connector unreachable", { status: 502 }));
      }
      if (req.method !== "POST" || path !== "/v1/chat/completions")
        return new Response("not found", { status: 404 });
      const payload: unknown = await req.json();
      if (
        payload === null ||
        typeof payload !== "object" ||
        Array.isArray(payload)
      )
        return new Response("Invalid request", { status: 400 });
      const route = piRouteOf();
      const decision = await resolveRoute(route.model, "balanced");
      if (
        decision.pause ||
        decision.provider.zdr !== true ||
        !decision.hosts.length
      )
        return new Response("Replay model unavailable", { status: 503 });
      const body = atReplayInstant(
        JSON.stringify(
          onLifeRoute({ ...payload }, { ...route, hosts: decision.hosts })
        ),
        to.at
      );
      return await fetch(`${openRouter}${path.replace(V1, "")}`, {
        body,
        headers,
        method: req.method,
      });
    },
    hostname: "127.0.0.1",
    idleTimeout: 255,
    port,
  });
  try {
    return await run(`http://127.0.0.1:${server.port}`);
  } finally {
    await server.stop(true);
  }
}

/** What the key has spent so far, in dollars. */
export async function spentOf(key: string) {
  const r = await fetch(`${OPENROUTER}/key`, {
    headers: { authorization: `Bearer ${key}` },
  });
  return z
    .object({ data: z.object({ usage: z.number() }) })
    .parse(await r.json()).data.usage;
}

/** Hermes Agent, one-shot, its home in the copy (its own memory lasts the run), only the life tools: its session. */
async function runHermes(
  text: string,
  env: Record<string, string>,
  dir: string,
  pass: string
) {
  const home = join(dir, "hermes.home");
  const { model } = piRouteOf();
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "config.yaml"),
    `${JSON.stringify({
      mcp_servers: { life: { url: `${pass}/mcp` } },
      model: { default: model, provider: "openrouter" },
    })}\n`
  );
  // Its answer is read back from its session; what it says on stderr goes to the agent's log.
  await execOk(
    [
      "hermes",
      "-z",
      text,
      "-m",
      model,
      "--provider",
      "openrouter",
      "-t",
      "life",
    ],
    {
      env: {
        ...env,
        HERMES_HOME: home,
        HERMES_YOLO_MODE: "1",
        OPENROUTER_API_KEY: "replay",
        OPENROUTER_BASE_URL: `${pass}/v1`,
      },
      timeout: 30 * 60_000,
    }
  );
  return { path: join(home, "state.db"), session: latestHermesSession(home) };
}

/**
 * One of the app's acts on the bot's chat, signed in as its account: `clear` (it keeps one chat across runs: a run's
 * first wake empties it, so each run starts fresh like Hermes') or `stop` (its running turn).
 */
async function onRakazoChat(key: string, act: "clear" | "stop") {
  const bots = z
    .object({
      data: z.array(z.object({ id: z.string(), name: z.string() })),
    })
    .parse(
      await (
        await fetch(`${RAKAZO_URL}/api/v1/models`, {
          headers: { authorization: `Bearer ${key}` },
        })
      ).json()
    );
  const bot = bots.data.find((b) => b.name === RAKAZO_BOT);
  if (!bot) {
    throw new Error(`Rakazo has no bot ${RAKAZO_BOT}`);
  }
  const password = (
    await execOk(["op", "read", `${RAKAZO_ITEM}/password`])
  ).trim();
  const email = (
    await execOk(["op", "read", `${RAKAZO_ITEM}/username`])
  ).trim();
  const post = (path: string, body: unknown, session = "") =>
    fetch(`${RAKAZO_URL}${path}`, {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        cookie: session,
        origin: RAKAZO_URL,
      },
      method: "POST",
    });
  const signIn = await post("/api/auth/sign-in/email", { email, password });
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const done = await post(
    `/rpc/threads/${act}`,
    { json: { botId: bot.id } },
    cookie
  );
  if (!done.ok) {
    throw new Error(`Rakazo's chat: ${act} refused (${done.status})`);
  }
}

/**
 * Rakazo, its bot `life` set up once on this Mac with only the Life MCP (docs/operations.md, "The replay"): one task,
 * waited on, then its newest pi session (this wake's: one bot, one wake at a time) copied into the copy. Its chat
 * carries the run's earlier wakes, as Rakazo's bots work. Rakazo caps no turn (a first morning's wake ran past 90
 * minutes), so a wake's turn is stopped after `LIFE_REPLAY_WAKE_MINUTES` (20): what it decided by then is its wake.
 */
async function runRakazo(
  text: string,
  env: Record<string, string>,
  dir: string
) {
  const newest = async () =>
    (
      await execOk([
        "docker",
        "exec",
        RAKAZO_WORKER,
        "sh",
        "-c",
        "ls -t /data/pi-sessions/*/*/*.jsonl 2>/dev/null | head -1",
      ])
    ).trim();
  const key = (await execOk(["op", "read", `${RAKAZO_ITEM}/api key`])).trim();
  const sessions = join(dir, "rakazo.sessions");
  if (!existsSync(sessions)) {
    await onRakazoChat(key, "clear");
  }
  const before = await newest();
  const budget = Number(process.env.LIFE_REPLAY_WAKE_MINUTES ?? 20) * 60_000;
  const task = exec(
    ["rakazo", "task", "create", RAKAZO_BOT, text, "--wait", "--json"],
    {
      env: { ...env, RAKAZO_API_KEY: key, RAKAZO_URL },
      timeout: budget + 5 * 60_000,
    }
  );
  /** The budget's stop, once it fired: its refusal, or nothing. */
  let stop: Promise<unknown> | undefined;
  const timer = setTimeout(() => {
    stop = onRakazoChat(key, "stop").then(
      () => undefined,
      (error: unknown) => error
    );
  }, budget);
  const { code: exitCode } = await task.finally(() => clearTimeout(timer));
  const refused = await stop;
  // A stopped turn ends its task cancelled (exit 1); any other failure, or a refused stop of a failed task, fails the wake.
  if (exitCode !== 0 && !(stop !== undefined && refused === undefined)) {
    if (refused instanceof Error) {
      throw refused;
    }
    throw new Error(
      refused === undefined
        ? `Rakazo's task failed (exit ${exitCode})`
        : Bun.inspect(refused)
    );
  }
  const session = await newest();
  if (!session || session === before) {
    throw new Error("Rakazo's task wrote no session");
  }
  mkdirSync(sessions, { recursive: true });
  const path = join(sessions, basename(session));
  await execOk(["docker", "cp", `${RAKAZO_WORKER}:${session}`, path]);
  return { path, session: basename(session, ".jsonl") };
}

/** The outside agents, each from its own CLI, each returning the session it wrote. */
const AGENTS: Record<
  string,
  (
    text: string,
    env: Record<string, string>,
    dir: string,
    pass: string
  ) => Promise<{ path: string; session: string }>
> = { hermes: runHermes, rakazo: runRakazo };

if (import.meta.main) {
  const {
    positionals: [name = ""],
  } = parseScriptArgs({ allowPositionals: true });
  const run = AGENTS[name];
  if (!run) {
    throw new Error(
      `no outside agent ${name} (${Object.keys(AGENTS).join(", ")})`
    );
  }
  const env = process.env as Record<string, string | undefined>;
  const dir = env.LIFE_MACHINE_DIR ?? "";
  if (
    !(
      env.LIFE_REPLAY_CLOCK !== undefined &&
      env.LIFE_REPLAY_CLOCK !== "" &&
      dir !== "" &&
      env.LIFE_REPLAY_MCP_URL !== undefined &&
      env.LIFE_REPLAY_MCP_URL !== ""
    )
  ) {
    throw new Error("run by scripts/evals/replay.ts --run only");
  }
  const ReplayEventSchema = z.discriminatedUnion("kind", [
    z.object({
      at: z.string(),
      id: z.string(),
      kind: z.literal("arrival"),
      people: z.array(z.string()),
      source: z.string(),
    }),
    z.object({
      answers: z.array(Row.shape.answer.extend({ key: z.string() })),
      at: z.string(),
      kind: z.literal("answers"),
    }),
    z.object({ at: z.string(), kind: z.literal("end") }),
  ]);
  const event: ReplayEvent = ReplayEventSchema.parse(
    JSON.parse(await Bun.stdin.text())
  );
  const file = join(dir, `${name}.pending.json`);
  const { pending, wake } = wakeOf(
    readJson<Pending>(file) ?? { arrivals: [] },
    event,
    Number(env.LIFE_REPLAY_WAKE_HOURS ?? 3)
  );
  writeJson(file, pending);
  if (wake) {
    const key = (await execOk(["op", "read", KEY_ITEM])).trim();
    const before = await spentOf(key);
    const session = await throughPass(
      {
        at: wake.at,
        key,
        mcpToken: env.LIFE_REPLAY_MCP_TOKEN ?? "",
        mcpUrl: env.LIFE_REPLAY_MCP_URL,
      },
      (pass) =>
        run(wakeTextOf(wake), cliEnv() as Record<string, string>, dir, pass)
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
