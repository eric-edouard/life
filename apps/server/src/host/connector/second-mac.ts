import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { open, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { writeUpload } from "../../agent-service-reads/ask-files";
import { clock, DAY, MIN, SECOND } from "../../core/clock";
import { redact } from "../../core/redact";
import { notDone, refusalDetailOf } from "../../core/refused";
import { LOCAL_PORT } from "./connector-http";
import { localKey } from "./local-key";
import type { StoredSatelliteStatus } from "./satellite-status";
import { readSatelliteStatus, satelliteLiveStateOf } from "./satellite-status";

// Read-only commands his agents run on his second Mac, while Files is on there (`satellite-files.ts` runs them). The queue
// is the gateway's, in memory: the second Mac asks for work (`handCommands`), so nothing listens on it, and a restart
// drops what waited, which can be asked again. Output is kept in a private temporary folder macOS clears by itself.

/** What the host hands the helper. */
export const SecondMacCommands = z.object({
  commands: z.array(z.object({ command: z.string(), id: z.string() })),
});

/** A result's exit code and the end of its errors, beside its output as the body: base64url JSON. */
export const RESULT_HEADER = "x-life-result";
const Result = z.object({ errors: z.string().max(4000), exitCode: z.number() });

/** An ask of the queue: a new command, or to go on waiting for the one `wait` names. */
export const SecondMacAsk = z.union([
  z
    .object({
      command: z.string().min(1).max(100_000),
      computer: z.string().min(1).max(80).optional(),
    })
    .strict(),
  z.object({ wait: z.string().min(1).max(100) }).strict(),
]);
export type SecondMacAsk = z.infer<typeof SecondMacAsk>;

const SecondMacAnswer = z.union([
  z.object({ error: z.string() }),
  z.object({ result: z.record(z.string(), z.unknown()) }),
]);

/** One hold of the helper's ask for work: under the helper's own 15 s limit. */
const HAND_MS = 10 * SECOND;
/** No ask from it for this long: it is asleep, offline or its switch is off. */
const SILENT_MS = 30 * SECOND;
/** One hold of an agent's ask: under its tool call's limit. */
const ANSWER_MS = MIN;
const STEP_MS = 100;
const TEXT_BYTES = 40_000;

interface Run {
  at: number;
  clientId: string;
  command: string;
  computer: string;
  id: string;
  result?: z.infer<typeof Result> & { bytes: number; output: string };
  state: "done" | "lost" | "running" | "waiting";
}

const runs = new Map<string, Run>();
const askedAt = new Map<string, number>();

const nowMs = () => clock().getTime();
const isListening = (clientId: string) =>
  nowMs() - (askedAt.get(clientId) ?? 0) < SILENT_MS;

/** Holds until `isReady`, `ms` pass or `signal` ends it. */
async function held(
  isReady: () => boolean,
  ms: number,
  signal?: AbortSignal
): Promise<void> {
  const until = performance.now() + ms;
  while (!isReady() && performance.now() < until) {
    if (signal?.aborted === true) {
      return;
    }
    await Bun.sleep(STEP_MS);
  }
}

/**
 * The commands waiting for helper `clientId`, held until there is one. `running` is what it still runs: a command handed
 * before and neither there nor answered is lost (the helper restarted, or its answer never got through).
 */
export async function handCommands(
  clientId: string,
  running: readonly string[],
  { holdMs = HAND_MS, signal }: { holdMs?: number; signal?: AbortSignal } = {}
): Promise<z.infer<typeof SecondMacCommands>> {
  askedAt.set(clientId, nowMs());
  const own = () => [...runs.values()].filter((r) => r.clientId === clientId);
  for (const run of own()) {
    if (run.state === "running" && !running.includes(run.id)) {
      run.state = "lost";
    }
  }
  const waiting = () => own().filter((r) => r.state === "waiting");
  await held(() => waiting().length > 0, holdMs, signal);
  if (signal?.aborted === true) {
    return { commands: [] };
  }
  askedAt.set(clientId, nowMs());
  return {
    commands: waiting().map((run) => {
      run.state = "running";
      return { command: run.command, id: run.id };
    }),
  };
}

/** Keeps the output helper `clientId` sends for command `id`, once and whole; why not, in words, otherwise. */
export async function keepResult(
  clientId: string,
  id: string,
  {
    body,
    header,
    length,
  }: {
    body: ReadableStream<Uint8Array> | null;
    header: string | undefined;
    length: number | undefined;
  }
): Promise<string | undefined> {
  const run = runs.get(id);
  if (run?.clientId !== clientId || run.state !== "running") {
    return "no such command is running";
  }
  let said: z.infer<typeof Result>;
  try {
    said = Result.parse(
      JSON.parse(Buffer.from(header ?? "", "base64url").toString("utf8"))
    );
  } catch {
    return "not a result";
  }
  const dir = mkdtempSync(join(tmpdir(), "life-second-mac-"));
  let isKept = false;
  try {
    const part = join(dir, "part");
    const file = await open(part, "wx", 0o600);
    let bytes = 0;
    try {
      const written =
        body === null ? { size: 0 } : await writeUpload(body, file);
      if ("refused" in written) {
        return written.refused;
      }
      bytes = written.size;
    } finally {
      await file.close();
    }
    if (length !== undefined && bytes !== length) {
      return "cut";
    }
    const output = join(dir, "output");
    await rename(part, output);
    // Read again after the last wait: another copy of this result may have ended first.
    if (runs.get(id)?.state !== "running") {
      return "no such command is running";
    }
    run.result = { ...said, bytes, output };
    run.state = "done";
    isKept = true;
    return undefined;
  } finally {
    if (!isKept) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

/** Why no command can go to second Mac `st` now, and what changes that. */
const silenceOf = (st: StoredSatelliteStatus): string => {
  if (st.files !== true) {
    return `${st.name}: Files is off there; its switch is in Life's window on that Mac.`;
  }
  const state = satelliteLiveStateOf({ now: clock(), st });
  return state === "paused"
    ? `${st.name}: Life is paused there.`
    : `${st.name}: not answering (${state === "asleep" ? "asleep" : "asleep, offline or just waking"}), last heard ${st.lastSeenAt}.`;
};

/** The one second Mac to run on: `computer` by name, or the only one that listens. */
function secondMacOf(
  computer: string | undefined,
  known: readonly StoredSatelliteStatus[]
): StoredSatelliteStatus {
  if (known.length === 0) {
    throw notDone("no second Mac is connected to this Life.");
  }
  const named =
    computer === undefined
      ? known
      : known.filter((s) => s.name.toLowerCase() === computer.toLowerCase());
  if (named.length === 0) {
    throw notDone(
      `no second Mac is called ${computer}. Connected: ${known.map((s) => s.name).join(", ")}.`
    );
  }
  const listening = named.filter((s) => isListening(s.clientId));
  const [only, another] = listening;
  if (only === undefined) {
    throw notDone(named.map(silenceOf).join(" "));
  }
  if (another !== undefined) {
    throw notDone(
      `name one in \`computer\`: ${listening.map((s) => s.name).join(", ")}.`
    );
  }
  return only;
}

/** What the agent reads of `run` now. */
async function answerOf(run: Run): Promise<Record<string, unknown>> {
  const { computer, id, result } = run;
  if (run.state === "lost") {
    throw notDone(
      `${computer} lost this command before answering. Run it again.`
    );
  }
  if (result === undefined) {
    return {
      computer,
      isAnswering: isListening(run.clientId),
      running: id,
    };
  }
  const { bytes, errors, exitCode, output } = result;
  const start = await Bun.file(output).slice(0, TEXT_BYTES).bytes();
  return {
    bytes,
    computer,
    ...(errors.trim() === "" ? {} : { errors: redact(errors) }),
    exitCode,
    output,
    // A zero byte: no text to show, the file holds it.
    ...(bytes === 0 || start.includes(0)
      ? {}
      : { text: redact(new TextDecoder().decode(start)) }),
    ...(bytes > TEXT_BYTES ? { isTextCut: true } : {}),
  };
}

/** The queue's answer to an agent's ask: the result, or that it still runs after one hold. */
export async function askSecondMac(
  ask: SecondMacAsk,
  {
    holdMs = ANSWER_MS,
    known = Object.values(readSatelliteStatus()),
    signal,
  }: {
    holdMs?: number;
    known?: readonly StoredSatelliteStatus[];
    signal?: AbortSignal;
  } = {}
): Promise<Record<string, unknown>> {
  let run: Run | undefined;
  if ("wait" in ask) {
    run = runs.get(ask.wait);
    if (run === undefined) {
      throw notDone(
        "this Life no longer has that command: it restarted, or a day passed. Run it again."
      );
    }
  } else {
    const mac = secondMacOf(ask.computer, known);
    for (const old of runs.values()) {
      if (nowMs() - old.at > DAY) {
        runs.delete(old.id);
      }
    }
    run = {
      at: nowMs(),
      clientId: mac.clientId,
      command: ask.command,
      computer: mac.name,
      id: randomUUID(),
      state: "waiting",
    };
    runs.set(run.id, run);
  }
  const { id } = run;
  const isEnded = () => {
    const state = runs.get(id)?.state;
    return state === "done" || state === "lost";
  };
  await held(isEnded, holdMs, signal);
  return await answerOf(run);
}

/** Whether a second Mac last said its Files switch is on. */
export const hasSecondMacFiles = (): boolean =>
  Object.values(readSatelliteStatus()).some((s) => s.files === true);

const ASK_URL = `http://127.0.0.1:${LOCAL_PORT}/second-mac`;

/** Asks the gateway's queue from the agent tool server; its refusal comes back as the error's words. */
export async function callSecondMac(
  ask: SecondMacAsk
): Promise<Record<string, unknown>> {
  const response = await fetch(ASK_URL, {
    body: JSON.stringify(ask),
    headers: {
      authorization: `Bearer ${localKey()}`,
      "content-type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(ANSWER_MS + 30 * SECOND),
  });
  const answer = SecondMacAnswer.safeParse(
    await response.json().catch(() => null)
  );
  if (!answer.success) {
    throw new Error(`the gateway refused the ask (HTTP ${response.status}).`);
  }
  if ("error" in answer.data) {
    throw notDone(refusalDetailOf(answer.data.error));
  }
  return answer.data.result;
}
