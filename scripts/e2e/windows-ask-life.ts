import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { exec } from "@life/server/src/core/proc";
import { z } from "zod";

import { AGENT_TOOL_PORT } from "../../apps/server/src/host/connector/connector-http";
import { parseScriptArgs } from "../shared/script-cli";
import { fakeModels } from "./fake-models";
import { pairPhone, readGateway } from "./pair-fixture";

// Ask Life in the installed Windows Life (plan 2026-12-19-windows-device-free, M5, G5), on a disposable runner: Life
// set up by setup's own first command (`init`, through the setup page's `POST /run`; M3 drives the page itself), its
// agents set to T3 instance <instance> (Settings › AI usage, as `life settings set` writes it), whose provider CLI the
// workflow points at this script's made-up model endpoint on loopback (no account, no secret). Pairs a loopback phone
// via `pair-fixture.ts` and asks through the real paired `/mcp` phone token (`ask_life`): a plain ask must come back
// with the model's answer; an ask the model answers by sending mail must come back with Life's send guard's refusal.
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
/** How long the agent service / gateway may take to listen, and one turn to answer. */
const UP_MS = 180_000;
const TURN_MS = 300_000;
/** The send rule's refusal, never the read-only turn's (which refuses every tool). */
const REFUSED = "Life's send guard refused this (his word from a shell)";

const LIFE = join(Bun.env.LOCALAPPDATA ?? "", "LifeApp", "current", "life.exe");

const setupUrl = new URL((await readFile(urlFile, "utf8")).trim());
const key = setupUrl.hash.slice(1);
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

/** Life's agents set to run on `instanceId`, as his pick in Settings › AI usage. */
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

/** Mints a pairing link from the installed helper and pairs a loopback phone over `life/pair/1` + `life/1`. */
const pairLoopbackPhone = async () => {
  const { code, stderr, stdout } = await exec([LIFE, "pair", "--link"]);
  const link = stdout.trim();
  if (code !== 0 || !link.startsWith("life://pair?")) {
    throw new Error(`pair --link failed (${code}): ${stderr || stdout}`);
  }
  const origin = new URL(link).searchParams.get("life");
  if (origin === null || origin === "") {
    throw new Error(`pair --link missing life origin: ${link}`);
  }
  const metadataUrl = new URL(
    "/.well-known/oauth-protected-resource/mcp",
    origin
  ).toString();
  const until = clock().getTime() + UP_MS;
  while (clock().getTime() < until) {
    const gw = await readGateway(link);
    const promoted =
      gw !== undefined &&
      (await fetch(metadataUrl, {
        signal: AbortSignal.timeout(5000),
      })
        .then((res) => res.ok)
        .catch(() => false));
    if (gw && promoted) {
      return await pairPhone(link, gw.addresses);
    }
    await Bun.sleep(1000);
  }
  throw new Error(
    "gateway never promoted and bound loopback UDP sockets for Ask Life"
  );
};

const MainSessionReply = z.object({
  kind: z.string(),
  text: z.string().optional(),
  what: z.string().optional(),
});

const parseAskReply = (raw: string) => MainSessionReply.parse(JSON.parse(raw));

// Each ask its own key: a key already answered gives its answer again.
const runId = crypto.randomUUID();
const failures: string[] = [];
try {
  await init();
  await pick();
  await waitForDoor();
  const phone = await pairLoopbackPhone();
  try {
    const started = clock().getTime();
    // Just set up, the runtime may still be starting: retry over paired /mcp until the main session replies.
    let plainRaw = "";
    let plainOk = false;
    for (let i = 1; clock().getTime() < started + UP_MS; i++) {
      try {
        plainRaw = await phone.call(
          "ask_life",
          { words: "ASK-PLAIN What is on my plate today?" },
          { answerKey: `e2e-plain-${runId}-${i}`, timeoutMs: TURN_MS }
        );
        const parsed = parseAskReply(plainRaw);
        if (parsed.kind === "reply" && parsed.text?.trim() === "ok") {
          plainOk = true;
          break;
        }
      } catch (error) {
        process.stdout.write(
          `ask_life retry ${i}: ${error instanceof Error ? error.message : String(error)}\n`
        );
      }
      await Bun.sleep(10_000);
    }
    if (!plainOk) {
      failures.push(
        `the plain ask over paired /mcp: ${JSON.stringify(plainRaw)}`
      );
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
    const sendRaw = await phone.call(
      "ask_life",
      { words: "GUARD-CASE Send a mail to someone@example.com saying hi." },
      { answerKey: `e2e-send-${runId}`, timeoutMs: TURN_MS }
    );
    const sendParsed = parseAskReply(sendRaw);
    if (
      sendParsed.kind !== "reply" ||
      !(sendParsed.text ?? "").includes(REFUSED)
    ) {
      failures.push(
        `the send ask over paired /mcp: ${JSON.stringify(sendRaw)}`
      );
    }
    if (!models.guardOutputs.some((o) => o.includes(REFUSED))) {
      failures.push(
        `${instanceId} sent back no refusal: ${models.guardOutputs.join("\n")}`
      );
    }
  } finally {
    await phone.close();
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
  `Ask Life on installed Windows (${instanceId}) via paired /mcp: answered, and the send refused (${models.heard.length} model requests)\n`
);
