import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { realTime } from "@life/server/src/core/clock";
import { z } from "zod";

import { parseScriptArgs, startScriptProcess } from "../shared/script-cli";
import type { CleanEnv } from "./clean-env";
import { createCleanEnv } from "./clean-env";
import { fakeModels } from "./fake-models";
import { macBundleEnvOf, pickFreePortBlock } from "./packaged-onboarding";
import type { PairedPhone } from "./pair-fixture";
import { pairPhone, readGateway } from "./pair-fixture";

// Ask Life in the packaged macOS Life app (parity with `scripts/e2e/windows-ask-life.ts`), under `createCleanEnv()`:
// boots the packaged helper (`Life.app/Contents/Helpers/life`) or checkout CLI with loopback `fakeModels()` (zero
// secrets, zero external traffic, $0), starts the gateway + agent service on an isolated port block, pairs a loopback
// phone via `pair-fixture.ts`, proves `ask_life` succeeds over authenticated `/mcp`, and proves the send-guard refuses
// an unauthorized send.

export type MacAskLifeInstance = "claudeAgent" | "codex";

export const MAC_ASK_LIFE_USAGE =
  "Usage: bun scripts/e2e/mac-ask-life.ts <helper-binary> [--code-dir <dir>] [--instance <claudeAgent|codex>] [--out <dir>] [--port <n>] [--provider-dir <dir>]";

/** The send rule's refusal, never the read-only turn's (which refuses every tool). */
export const MAC_ASK_LIFE_REFUSED =
  "Life's send guard refused this (his word from a shell)";

const DEFAULT_UP_MS = 180_000;
const DEFAULT_TURN_MS = 300_000;
const HELPER_TIMEOUT_MS = 60_000;

const MainSessionReply = z.object({
  kind: z.string(),
  text: z.string().optional(),
  what: z.string().optional(),
});

export interface MacAskLifeArgs {
  binary: string;
  codeDir?: string;
  instanceId: MacAskLifeInstance;
  outDir?: string;
  port: number;
  providerDir?: string;
}

export interface MacAskLifeOptions {
  cmd: string[];
  instanceId?: MacAskLifeInstance;
  lifeCodeDir?: string;
  outDir?: string;
  port?: number;
  providerDir?: string;
  turnMs?: number;
  upMs?: number;
}

export interface MacAskLifeReport {
  instanceId: MacAskLifeInstance;
  modelRequests: number;
  plainReply: string;
  sendReply: string;
}

/** Parses and validates CLI arguments for `scripts/e2e/mac-ask-life.ts`. */
export function parseMacAskLifeArgs(
  argv?: readonly string[],
  options?: { usage?: string }
): MacAskLifeArgs {
  const {
    positionals: [binary],
    values: {
      "code-dir": codeDir,
      instance,
      out: outDir,
      port: portText,
      "provider-dir": providerDir,
    },
  } = parseScriptArgs(
    {
      allowPositionals: true,
      options: {
        "code-dir": { type: "string" },
        instance: { default: "claudeAgent", type: "string" },
        out: { type: "string" },
        port: { default: "0", type: "string" },
        "provider-dir": { type: "string" },
      },
      usage: options?.usage,
    },
    argv
  );
  if (binary === undefined || binary === "") {
    throw new Error(MAC_ASK_LIFE_USAGE);
  }
  if (instance !== "claudeAgent" && instance !== "codex") {
    throw new Error(
      `--instance must be "claudeAgent" or "codex", got ${JSON.stringify(instance)}`
    );
  }
  const port = Number(portText);
  if (
    !/^\d+$/u.test(portText) ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65_535
  ) {
    throw new Error(`--port must be an integer 0..65535, got ${portText}`);
  }
  return {
    binary,
    codeDir,
    instanceId: instance,
    outDir,
    port,
    providerDir,
  };
}

/**
 * Wires a `createCleanEnv()` sandbox for `life gateway` + `life agent-service` against loopback `fakeModels()`:
 * Builds the isolated environment for macOS Ask Life E2E: strips `LIFE_NOW` and leaves `LIFE_REPLAY_CLOCK` unset so
 * `gateway` executes `ask_life` instead of intercepting it with `RECORDED`, while `createCleanEnv()`'s isolated dirs
 * and fail-closed `HTTPS_PROXY=http://127.0.0.1:9` keep traffic strictly on loopback `fakeModelsUrl`.
 */
export function buildMacAskLifeEnv(
  clean: CleanEnv,
  options: {
    cmd: string[];
    fakeModelsUrl: string;
    gatewayPort: number;
    lifeCodeDir?: string;
  }
): {
  agentToolPort: number;
  codexHome: string;
  env: Record<string, string>;
} {
  // Claude Code onboarding marker inside isolated HOME, plus pre-seeded T3 providerInstances.claudeAgent.environment
  // inside isolated stateDir (t3-server strips ambient ANTHROPIC_* env vars and sets personalConfig: false, so
  // ~/.claude/settings.json is ignored; writeT3Settings() preserves providerInstances.claudeAgent.environment).
  writeFileSync(
    join(clean.homeDir, ".claude.json"),
    `${JSON.stringify({ hasCompletedOnboarding: true })}\n`,
    "utf8"
  );
  const t3UserdataDir = join(clean.stateDir, "agent-service", "t3", "userdata");
  mkdirSync(t3UserdataDir, { recursive: true });
  writeFileSync(
    join(t3UserdataDir, "settings.json"),
    `${JSON.stringify({
      providerInstances: {
        claudeAgent: {
          driver: "claudeAgent",
          enabled: true,
          environment: [
            {
              name: "ANTHROPIC_API_KEY",
              sensitive: false,
              value: "sk-made-up",
            },
            {
              name: "ANTHROPIC_BASE_URL",
              sensitive: false,
              value: options.fakeModelsUrl,
            },
            {
              name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
              sensitive: false,
              value: "1",
            },
          ],
        },
      },
    })}\n`,
    "utf8"
  );

  // Life's isolated Codex home (`memoryCodexHome` = join(MACHINE_DIR, "codex"), zero AGENTS.md).
  const codexHome = join(clean.machineDir, "codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(
    join(codexHome, "config.toml"),
    `model = "gpt-fake"\nopenai_base_url = "${options.fakeModelsUrl}/v1"\n`,
    "utf8"
  );
  writeFileSync(
    join(codexHome, "auth.json"),
    `${JSON.stringify({ OPENAI_API_KEY: "sk-made-up" })}\n`,
    "utf8"
  );

  const macBundleEnv = macBundleEnvOf(
    options.cmd,
    clean.env.PATH ?? "",
    options.lifeCodeDir
  );
  const {
    LIFE_NOW: _frozen,
    LIFE_REPLAY_CLOCK: _replay,
    ...baseEnv
  } = clean.env;
  const env: Record<string, string> = {
    ...baseEnv,
    ...macBundleEnv,
    ANTHROPIC_API_KEY: "sk-made-up",
    ANTHROPIC_BASE_URL: options.fakeModelsUrl,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    LIFE_PORT: String(options.gatewayPort),
  };
  return {
    // Matches `AGENT_TOOL_PORT = PUBLIC_PORT + 2` in connector-http.ts.
    agentToolPort: options.gatewayPort + 2,
    codexHome,
    env,
  };
}

async function runHelper(
  baseCmd: string[],
  args: string[],
  env: Record<string, string>,
  timeoutMs = HELPER_TIMEOUT_MS
): Promise<{ code: number; stderr: string; stdout: string }> {
  const proc = Bun.spawn([...baseCmd, ...args], {
    env,
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stderr, stdout };
}

async function stopProcess(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
): Promise<void> {
  if (!proc || proc.exitCode !== null) {
    return;
  }
  proc.kill("SIGTERM");
  const exited = await Promise.race([
    proc.exited.then(() => true),
    Bun.sleep(5000).then(() => false),
  ]);
  if (!exited) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

async function waitForAgentDoor(
  port: number,
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  upMs: number
): Promise<void> {
  const until = realTime() + upMs;
  while (realTime() < until) {
    if (proc.exitCode !== null) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`agent-service exited early (${proc.exitCode}): ${err}`);
    }
    const up = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
    if (up) {
      return;
    }
    await Bun.sleep(1000);
  }
  throw new Error(`the agent service never listened on ${port}`);
}

async function waitForGatewayBind(
  link: string,
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  upMs: number
): Promise<{ addresses: string[]; pid: number }> {
  const until = realTime() + upMs;
  while (realTime() < until) {
    if (proc.exitCode !== null) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`gateway exited early (${proc.exitCode}): ${err}`);
    }
    const gw = await readGateway(link);
    if (gw) {
      return gw;
    }
    await Bun.sleep(500);
  }
  throw new Error("gateway never bound loopback UDP sockets for Ask Life");
}

const parseAskReply = (raw: string) => MainSessionReply.parse(JSON.parse(raw));

/**
 * Drives the two Ask Life assertions over a paired `/mcp` phone connection against loopback `fakeModels()`:
 * 1. Plain ask (`ASK-PLAIN`) returns `"ok"` and reached the selected provider's loopback API.
 * 2. Unauthorized send ask (`GUARD-CASE`) is refused by Life's send guard and echoed back to both the model and phone.
 */
export async function verifyAskLifeOverPhone(
  phone: Pick<PairedPhone, "call">,
  models: Pick<ReturnType<typeof fakeModels>, "guardOutputs" | "heard">,
  instanceId: MacAskLifeInstance,
  options?: { retryDelayMs?: number; turnMs?: number; upMs?: number }
): Promise<{ modelRequests: number; plainReply: string; sendReply: string }> {
  const upMs = options?.upMs ?? DEFAULT_UP_MS;
  const turnMs = options?.turnMs ?? DEFAULT_TURN_MS;
  const retryDelayMs = options?.retryDelayMs ?? 10_000;
  const runId = crypto.randomUUID();
  const failures: string[] = [];

  const started = realTime();
  let plainRaw = "";
  let plainOk = false;
  for (let i = 1; realTime() < started + upMs; i += 1) {
    try {
      plainRaw = await phone.call(
        "ask_life",
        { words: "ASK-PLAIN What is on my plate today?" },
        { answerKey: `e2e-plain-${runId}-${i}`, timeoutMs: turnMs }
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
    await Bun.sleep(retryDelayMs);
  }
  if (!plainOk) {
    failures.push(
      `the plain ask over paired /mcp: ${JSON.stringify(plainRaw)}`
    );
  }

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
    { words: "GUARD-CASE Send a mail to someone@example.test saying hi." },
    { answerKey: `e2e-send-${runId}`, timeoutMs: turnMs }
  );
  const sendParsed = parseAskReply(sendRaw);
  if (
    sendParsed.kind !== "reply" ||
    !(sendParsed.text ?? "").includes(MAC_ASK_LIFE_REFUSED)
  ) {
    failures.push(`the send ask over paired /mcp: ${JSON.stringify(sendRaw)}`);
  }
  if (!models.guardOutputs.some((o) => o.includes(MAC_ASK_LIFE_REFUSED))) {
    failures.push(
      `${instanceId} sent back no refusal: ${models.guardOutputs.join("\n")}`
    );
  }

  if (failures.length > 0) {
    throw new Error(
      `Ask Life on macOS (${instanceId}):\n  ${failures.join("\n  ")}`
    );
  }
  return {
    modelRequests: models.heard.length,
    plainReply: plainRaw,
    sendReply: sendRaw,
  };
}

/**
 * Runs the full macOS Ask Life + send-guard E2E proof under an isolated `createCleanEnv()` sandbox with loopback
 * `fakeModels()` (zero secrets, zero external traffic).
 */
export async function runMacAskLife(
  options: MacAskLifeOptions
): Promise<MacAskLifeReport> {
  const instanceId = options.instanceId ?? "claudeAgent";
  const upMs = options.upMs ?? DEFAULT_UP_MS;
  const turnMs = options.turnMs ?? DEFAULT_TURN_MS;

  const extraPath: string[] = [];
  if (options.providerDir !== undefined && options.providerDir !== "") {
    extraPath.push(options.providerDir);
  } else {
    const providerBin = Bun.which(instanceId === "codex" ? "codex" : "claude");
    if (providerBin !== null) {
      extraPath.push(dirname(providerBin));
    }
  }

  const clean = createCleanEnv({
    extraPath,
    hostileGit: true,
    lifeCodeDir: options.lifeCodeDir,
  });
  const models = fakeModels(200, options.port ?? 0);
  let gatewayProc: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let agentServiceProc: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let phone: PairedPhone | undefined;
  try {
    const gatewayPort = await pickFreePortBlock();
    const { agentToolPort, env } = buildMacAskLifeEnv(clean, {
      cmd: options.cmd,
      fakeModelsUrl: models.url,
      gatewayPort,
      lifeCodeDir: options.lifeCodeDir,
    });

    const init = await runHelper(
      options.cmd,
      [
        "init",
        "--name",
        "Avery Sample",
        "--engine",
        "claude",
        "--email",
        "avery@example.test",
      ],
      env
    );
    if (init.code !== 0) {
      throw new Error(
        `init failed (${init.code}): ${init.stderr}\n${init.stdout}`
      );
    }

    const pick = await runHelper(
      options.cmd,
      [
        "settings",
        "set",
        "agentService.defaultSelection",
        JSON.stringify({ instanceId }),
        "--said",
        `Run my agents on ${instanceId}.`,
        "--yes",
      ],
      env
    );
    if (pick.code !== 0) {
      throw new Error(
        `picking ${instanceId} failed (${pick.code}): ${pick.stderr}\n${pick.stdout}`
      );
    }

    gatewayProc = startScriptProcess([...options.cmd, "gateway"], {
      env,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });
    agentServiceProc = startScriptProcess([...options.cmd, "agent-service"], {
      env,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "pipe",
    });

    await waitForAgentDoor(agentToolPort, agentServiceProc, upMs);

    const pair = await runHelper(options.cmd, ["pair", "--link"], env);
    const link = pair.stdout.trim();
    if (pair.code !== 0 || !link.startsWith("life://pair?")) {
      throw new Error(
        `pair --link failed (${pair.code}): ${pair.stderr || pair.stdout}`
      );
    }
    const gw = await waitForGatewayBind(link, gatewayProc, upMs);
    phone = await pairPhone(link, gw.addresses);

    const verified = await verifyAskLifeOverPhone(phone, models, instanceId, {
      turnMs,
      upMs,
    });
    return { instanceId, ...verified };
  } finally {
    await phone?.close().catch(() => undefined);
    await Promise.all([
      stopProcess(agentServiceProc),
      stopProcess(gatewayProc),
    ]);
    if (options.outDir !== undefined && options.outDir !== "") {
      await mkdir(options.outDir, { recursive: true });
      await writeFile(
        join(options.outDir, "model-requests.jsonl"),
        models.heard.map((h) => JSON.stringify(h)).join("\n")
      );
    }
    await models.server.stop(true);
    clean.cleanup();
  }
}

if (import.meta.main) {
  const parsed = parseMacAskLifeArgs(undefined, { usage: MAC_ASK_LIFE_USAGE });
  const report = await runMacAskLife({
    cmd: [parsed.binary],
    instanceId: parsed.instanceId,
    lifeCodeDir: parsed.codeDir,
    outDir: parsed.outDir,
    port: parsed.port,
    providerDir: parsed.providerDir,
  });
  process.stdout.write(
    `Ask Life on macOS (${report.instanceId}) via paired /mcp: answered, and the send refused (${report.modelRequests} model requests)\n`
  );
}
