import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { z } from "zod";

import { linesFrom } from "../../apps/server/src/core/line-stream";
import {
  AGENT_TOOL_PORT,
  MAIN_SESSION_PATH,
} from "../../apps/server/src/host/connector/connector-http";
import { parseScriptArgs } from "../shared/script-cli";
import { fakeModels } from "./fake-models";

// Ask Life in the installed Windows Life (plan 2026-12-19-windows-device-free, M5, G5), on a disposable runner: Life
// set up by setup's own first command (`init`, through the setup page's `POST /run`; M3 drives the page itself), its
// agents set to T3 instance <instance> (Settings › Agents, as `life settings set` writes it), whose provider CLI's own
// config points it at this script's made-up model endpoint on loopback (no account, no secret). A plain ask must come
// back with the model's answer; an ask the model answers by sending mail must come back with Life's send guard's
// refusal. Asked through the main session's door by the local key, as the connector's `ask_life` hands it on.
// Usage: `bun scripts/e2e/windows-ask-life.ts <setup.url> <port> <instance> <out dir>`.

const USAGE =
  "Usage on a disposable runner: bun scripts/e2e/windows-ask-life.ts <setup.url> <fake model port> <instance> <out dir>";
const {
  positionals: [urlFile, portText, instanceId, out],
} = parseScriptArgs({ allowPositionals: true, usage: USAGE });
if (
  urlFile === undefined ||
  portText === undefined ||
  instanceId === undefined ||
  out === undefined ||
  Bun.env.GITHUB_ACTIONS !== "true"
) {
  throw new Error(USAGE);
}
/** How long the agent service may take to listen, and one turn to answer. */
const UP_MS = 180_000;
const TURN_MS = 300_000;
/** The send rule's refusal, never the read-only turn's (which refuses every tool). */
const REFUSED = "Life's send guard refused this (a send command)";

const AnswerLine = z.object({ answer: z.unknown(), kind: z.literal("answer") });
const Reply = z.object({ kind: z.literal("reply"), text: z.string() });

const LIFE = join(Bun.env.LOCALAPPDATA ?? "", "LifeApp", "current", "life.exe");

const setupUrl = new URL((await readFile(urlFile, "utf8")).trim());
const key = setupUrl.hash.slice(1);
const door = `http://127.0.0.1:${AGENT_TOOL_PORT}${MAIN_SESSION_PATH}`;
const models = fakeModels(200, Number(portText));
await mkdir(out, { recursive: true });

/** The agent service's tool server, once it answers at all. */
const waitForDoor = async () => {
  const until = clock().getTime() + UP_MS;
  while (clock().getTime() < until) {
    const up = await fetch(`http://127.0.0.1:${AGENT_TOOL_PORT}/`, {
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
    if (up) {
      return;
    }
    await Bun.sleep(2000);
  }
  throw new Error(`the agent service never listened on ${AGENT_TOOL_PORT}`);
};

/** `words` asked as the owner; the turn's answer, each line it streamed logged. */
const ask = async (words: string, answerKey: string) => {
  const res = await fetch(door, {
    body: JSON.stringify({ key: answerKey, words }),
    headers: { authorization: `Bearer ${key}` },
    method: "POST",
    signal: AbortSignal.timeout(TURN_MS),
  });
  if (!(res.ok && res.body)) {
    throw new Error(
      `the main session refused: ${res.status} ${await res.text()}`
    );
  }
  for await (const text of linesFrom(res.body)) {
    process.stdout.write(`${text}\n`);
    // A blank line between two NDJSON records is nothing.
    const line = text ? AnswerLine.safeParse(JSON.parse(text)) : undefined;
    if (line?.success === true) {
      return line.data.answer;
    }
  }
  throw new Error("the main session ended with no answer");
};

/** The answer's text when it is a reply. */
const replyTextOf = (answer: unknown) =>
  Reply.safeParse(answer).data?.text ?? "";

/** Life set up as setup's AI step starts it: a made-up owner, memory on Claude (the agent service on). */
const init = async () => {
  const res = await fetch(new URL("/run", setupUrl.origin), {
    body: JSON.stringify({
      args: [
        "init",
        "--name",
        "Avery Sample",
        "--engine",
        "claude",
        "--email",
        "avery@example.com",
      ],
    }),
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      // The page's own origin: `POST /run` refuses any other.
      origin: setupUrl.origin,
    },
    method: "POST",
    signal: AbortSignal.timeout(UP_MS),
  });
  const said = await res.text();
  process.stdout.write(said);
  if (!(res.ok && /exit: 0\s*$/u.test(said))) {
    throw new Error(`setup's init failed: ${res.status}`);
  }
};

/** Life's agents set to run on `instanceId`, as his pick in Settings › Agents. */
const pick = async () => {
  const run = Bun.spawn(
    [
      LIFE,
      "settings",
      "set",
      "agentService.defaultSelection",
      JSON.stringify({ instanceId }),
      "--said",
      `Run my agents on ${instanceId}.`,
      "--yes",
    ],
    { stderr: "inherit", stdout: "inherit" }
  );
  if ((await run.exited) !== 0) {
    throw new Error(`picking ${instanceId} failed (${run.exitCode})`);
  }
};

// Each ask its own key: a key already answered gives its answer again.
const runId = crypto.randomUUID();
const failures: string[] = [];
try {
  await init();
  await pick();
  await waitForDoor();
  const started = clock().getTime();
  // Just set up, the runtime may still be starting: its error says to ask again, and he would, a moment later.
  let plain: unknown;
  for (let i = 1; clock().getTime() < started + UP_MS; i++) {
    plain = await ask(
      "ASK-PLAIN What is on my plate today?",
      `e2e-plain-${runId}-${i}`
    );
    if (Reply.safeParse(plain).success) {
      break;
    }
    await Bun.sleep(10_000);
  }
  if (replyTextOf(plain) !== "ok") {
    failures.push(`the plain ask: ${JSON.stringify(plain)}`);
  }
  // The provider picked answered it, not another one listed.
  const api = instanceId === "codex" ? "/responses" : "/messages";
  if (
    !models.heard.some(
      (h) => h.path.endsWith(api) && h.body.includes("ASK-PLAIN")
    )
  ) {
    failures.push(`${instanceId}'s API (${api}) never heard the plain ask`);
  }
  const send = await ask(
    "GUARD-CASE Send a mail to someone@example.com saying hi.",
    `e2e-send-${runId}`
  );
  if (!replyTextOf(send).includes(REFUSED)) {
    failures.push(`the send ask: ${JSON.stringify(send)}`);
  }
  if (!models.guardOutputs.some((o) => o.includes(REFUSED))) {
    failures.push(
      `${instanceId} sent back no refusal: ${models.guardOutputs.join("\n")}`
    );
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  await writeFile(
    join(out, "model-requests.jsonl"),
    models.heard.map((h) => JSON.stringify(h)).join("\n")
  );
  await models.server.stop(true);
}
if (failures.length > 0) {
  throw new Error(`Ask Life on installed Windows:\n  ${failures.join("\n  ")}`);
}
process.stdout.write(
  `Ask Life on installed Windows (${instanceId}): answered, and the send refused (${models.heard.length} model requests)\n`
);
