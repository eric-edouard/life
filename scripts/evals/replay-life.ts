import { startScriptProcess } from "../shared/script-cli";
// `bun scripts/evals/replay-life.ts`: Life's own agents on his matters replay (docs/operations.md, "The replay"), the command
// `scripts/evals/replay.ts --run --agent life=…` runs per event. It runs Life's agent service in the copy on the event
// (`agent-service/replay-agent-service.ts`: the watcher's today, then the agent service's ticks as production runs them), on its pi route with the
// outside agents' key (`KEY_ITEM`), its door on a port of its own. Then a pointer per turn the agent service started
// (`wakes.jsonl` in the copy: pi's own session file and its lines before the turn, cost off the key's usage), or one
// empty pointer for an arrival no turn was started on: Life saw it and stayed quiet. Read back by the decision log.

import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { turnsAfterTurn } from "@life/server/src/agent-service-reads/agent-service-turn-reads";
import {
  AGENT_SERVICE_STORE,
  LIFE_CODE_DIR,
  PI_DIR,
} from "@life/server/src/core/paths";
import { execOk } from "@life/server/src/core/proc";
import { appendJsonl } from "../../apps/server/src/core/jsonl";
import { WakePointer } from "../../apps/server/src/core/replay-wake";
import type { ReplayEvent } from "./replay";
import { LIFE_COLUMN } from "./replay-log";
import { KEY_ITEM, spentOf } from "./replay-outside";

/** The copy's own ports (its door at +2): never his Life's, nor a question case's. */
const REPLAY_PORT = "46720";
/** A pi session file's name: `<time>_<ref>.jsonl`. */
const SESSION_FILE = /_(.+)\.jsonl$/u;

/** The agent service's turns after turn `after`: each with its session ref, once it has one. */
const turnsAfter = (after: number) => {
  if (!existsSync(AGENT_SERVICE_STORE)) {
    return [];
  }
  const db = new Database(AGENT_SERVICE_STORE, { readonly: true });
  try {
    return turnsAfterTurn(db, after);
  } finally {
    db.close();
  }
};

/** pi's session files, by ref (`<time>_<ref>.jsonl`), with their lines so far. */
const sessionsNow = () => {
  const dir = join(PI_DIR, "sessions");
  return new Map(
    (existsSync(dir) ? readdirSync(dir) : []).flatMap((f) => {
      const ref = f.match(SESSION_FILE)?.[1];
      const path = join(dir, f);
      return ref
        ? [
            [
              ref,
              {
                lines: readFileSync(path, "utf8").split("\n").length - 1,
                path,
              },
            ] as const,
          ]
        : [];
    })
  );
};

if (import.meta.main) {
  const { env } = process;
  const dir = env.LIFE_MACHINE_DIR ?? "";
  if (!(env.LIFE_REPLAY_CLOCK && dir)) {
    throw new Error("run by scripts/evals/replay.ts --run only");
  }
  const event = JSON.parse(await Bun.stdin.text()) as ReplayEvent;
  const key = (await execOk(["op", "read", KEY_ITEM])).trim();
  const before = await spentOf(key);
  const lastTurn = turnsAfter(0).at(-1)?.id ?? 0;
  const linesBefore = sessionsNow();
  const child = startScriptProcess(
    [
      "bun",
      join(
        LIFE_CODE_DIR,
        "apps/server/src/agent-service/replay-agent-service.ts"
      ),
    ],
    {
      env: { ...env, LIFE_PORT: REPLAY_PORT, OPENROUTER_API_KEY: key },
      stderr: "inherit",
      stdout: "ignore",
    }
  );
  if ((await child.exited) !== 0) {
    throw new Error(`Life's agent service failed on ${event.at}`);
  }
  const dollars = (await spentOf(key)) - before;
  const sessions = sessionsNow();
  const arrivals = event.kind === "arrival" ? [event.id] : [];
  const turns = turnsAfter(lastTurn).flatMap((t) => {
    const s = t.session ? sessions.get(t.session) : undefined;
    return s && t.session
      ? [
          {
            path: s.path,
            session: t.session,
            since: linesBefore.get(t.session)?.lines ?? 0,
          },
        ]
      : [];
  });
  const wakes =
    turns.length || arrivals.length
      ? (turns.length ? turns : [{ path: "", session: "" }]).map((t, i) => ({
          agent: LIFE_COLUMN,
          arrivals,
          at: event.at,
          dollars: i === 0 ? dollars : 0,
          ...t,
        }))
      : [];
  appendJsonl(join(dir, "wakes.jsonl"), WakePointer, wakes);
}
