import { afterEach, describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { AGENTS, createCodexActions } from "./setup/setup-agents.js";
import {
  aiCommand,
  aiPicks,
  aiIntegration,
  enterPair,
  notePhoneOnPairStep,
  LANGS,
  live,
  nextStep,
  phoneOriginProblem,
  S,
  savedStepOf,
  stepNow,
} from "./setup/setup-state.js";
import {
  createClaudeLines,
  createStepsUI,
  elapsedOf,
  progressOf,
  speechStatusOf,
  runFlowSteps,
  stepAnswerOf,
} from "./setup/setup-steps.js";

/** What setup.js snippets expect beside injected state (`new Function` saw the realm globals). */
const setupVmSandbox = (extra: Record<string, unknown>) =>
  ({
    AbortController: globalThis.AbortController,
    clearInterval: globalThis.clearInterval,
    clearTimeout: globalThis.clearTimeout,
    Promise: globalThis.Promise,
    queueMicrotask: globalThis.queueMicrotask,
    setInterval: globalThis.setInterval,
    setTimeout: globalThis.setTimeout,
    ...extra,
  }) satisfies Record<string, unknown>;

const vmValueOf = <T>(
  code: string,
  sandbox: Record<string, unknown>,
  is: (value: unknown) => value is T
): T => {
  const value: unknown = runInNewContext(code, setupVmSandbox(sandbox));
  if (!is(value)) {
    throw new TypeError("vm value mismatch");
  }
  return value;
};

const before = structuredClone(S);
afterEach(() => Object.assign(S, structuredClone(before)));
test("Windows explains speech availability without grading the PC", () => {
  S.computer = { capable: false, line: "32 GB" };
  const page = createStepsUI({ LANGS, S });
  expect(page.computer()).toContain(
    "This build doesn’t include local transcription"
  );
  expect(page.langs()).toContain("If you choose it");
  expect(page.langs()).toContain("Skip for now");
});

test("A saved Windows model needs an explicit check after a speech update", () => {
  S.computer = {
    capable: false,
    localLanguages: ["English"],
    speech: { recheck: "v3" },
  };
  S.speechChoice = "v3";
  const page = createStepsUI({ LANGS, S });
  expect(page.langs()).toContain("Transcription is paused");
  expect(stepAnswerOf("langs", { S })).toBe("Check this model");
  S.speechChoice = "ultra";
  expect(stepAnswerOf("langs", { S })).toBe("Install on this PC");
});

describe("windows-tray-pair", () => {
  const setupState: Record<string, unknown> = { phoneOriginProblem, S };
  const ui = createStepsUI(setupState);
  it("resumes a saved pairing page and requires setup before showing codes", () => {
    S.current = savedStepOf("phone");
    expect(stepNow()).toBe("pair");
    expect(savedStepOf("backup")).toBe("backup");
    S.app = { started: false };
    expect(ui.pair()).toContain("Pair an app");
    expect(ui.pair()).not.toContain("data-code");
    expect(stepAnswerOf("pair", setupState)).toBe("Set up Life…");
  });
  it("keeps pairing selected while startup status loads", () => {
    S.current = "pair";
    expect(S.app).toBeNull();
    expect(stepAnswerOf(stepNow(), setupState)).toBeNull();
    expect(ui.pair()).not.toContain("data-code");
    S.app = { started: true };
    expect(stepNow()).toBe("pair");
    expect(stepAnswerOf(stepNow(), setupState)).toBeNull();
    expect(ui.pair()).toContain("data-code");
    expect(ui.pair()).toContain("TestFlight");
    expect(ui.pair()).not.toContain("emailed");
  });
  it("requires a reachable address even after startup", () => {
    S.app = { phonePairProblem: "HTTPS required", started: true };
    expect(stepAnswerOf("pair", setupState)).toBeNull();
    expect(ui.pair()).toContain("HTTPS required");
    expect(ui.pair()).not.toContain("data-code");
    S.pairedAtEntry = true;
    S.app = { started: true };
    expect(ui.pair()).toContain("data-code");
  });
});

test("setup-explicit-known-step: an explicit done or broken step opens exactly there", () => {
  S.app = { started: true };
  S.hasBackup = true;
  S.ints = [{ id: "ai", state: "working" }];
  for (const target of ["ai", "backup"]) {
    S.current = target;
    S.explicitStep = target;
    expect(live()).toContain(target);
    expect(stepNow()).toBe(target);
    S.explicitStep = "";
    expect(live()).not.toContain(target);
  }
  S.ints = [{ id: "ai", state: "broken" }];
  S.current = "ai";
  S.explicitStep = "ai";
  expect(stepNow()).toBe("ai");
  S.explicitStep = "unknown";
  expect(live()).not.toContain("unknown");
});

/** `name`'s declaration in the setup page's source, from `start` to the end of that function. */
const setupSource = readFileSync(
  new URL("setup/setup.js", import.meta.url),
  "utf-8"
);
const sourceOf = (start: string, fn: string) => {
  const from = setupSource.indexOf(start);
  const end = setupSource.indexOf("\n}\n", setupSource.indexOf(fn, from));
  return setupSource.slice(from, end + 2);
};

test("a change on the agents page alone redraws it (its state is in the snapshot)", () => {
  const snapshot = vmValueOf(
    `(function () { ${sourceOf("function snapshot() {", "function snapshot")} return snapshot; })()`,
    { AGENTS, S, whatsapp: { view: {} } },
    (v): v is () => string => typeof v === "function"
  );
  const now = snapshot();
  expect(snapshot()).toBe(now);
  AGENTS.removing = "codex_1";
  try {
    expect(snapshot()).not.toBe(now);
  } finally {
    AGENTS.removing = undefined;
  }
});

test("a poll's list read before a tap's change never overwrites the newer list", async () => {
  type Rows = { instanceId: string }[];
  const answers: ((rows: Rows) => void)[] = [];
  interface AgentPollHarness {
    readAgents: (isPoll?: boolean) => Promise<void>;
    tap: () => void;
  }
  const isAgentPollHarness = (v: unknown): v is AgentPollHarness =>
    typeof v === "object" &&
    v !== null &&
    typeof Reflect.get(v, "readAgents") === "function" &&
    typeof Reflect.get(v, "tap") === "function";
  const { readAgents, tap } = vmValueOf(
    `${sourceOf("let agentTaps = 0;", "async function readAgents")}
    ({ readAgents, tap: () => { agentTaps += 1; } });`,
    {
      AGENTS,
      isAgentRows: (v: unknown) => Array.isArray(v),
      isBusyNow: () => false,
      providersAsk: () =>
        new Promise<Rows>((resolve) => {
          answers.push(resolve);
        }),
    },
    isAgentPollHarness
  );
  const savedRows = AGENTS.rows;
  try {
    const poll = readAgents(true);
    tap();
    const afterTap = readAgents();
    answers[1]?.([{ instanceId: "codex" }]);
    await afterTap;
    answers[0]?.([{ instanceId: "codex" }, { instanceId: "codex_1" }]);
    await poll;
    expect(AGENTS.rows?.map((r) => r.instanceId)).toEqual(["codex"]);
  } finally {
    AGENTS.rows = savedRows;
  }
});

type StartVoiceFn = (
  s: Record<string, unknown>,
  command: (args: string[]) => { code: number; error?: string },
  draw: () => void,
  writeSetting: (...args: never[]) => unknown,
  go: () => void
) => Promise<void>;

/** Compile the existing setup action once; inject all its side effects. */
const isStartVoiceFn = (v: unknown): v is StartVoiceFn =>
  typeof v === "function";

const startVoice: StartVoiceFn = (() => {
  const source = readFileSync(
    new URL("setup/setup.js", import.meta.url),
    "utf-8"
  );
  const body = source
    .split("async function startVoice() {")[1]
    ?.split("\n}\n")[0];
  if (body === undefined) {
    throw new Error("startVoice body missing from setup.js");
  }
  return vmValueOf(
    `async function startVoice(S, command, draw, writeSetting, go) { ${body} }
    startVoice;`,
    {},
    isStartVoiceFn
  );
})();

test("windows-setup-languages-errors: Other is offered and a refused language save shows its reason", async () => {
  expect(LANGS.at(-1)).toBe("Other");
  expect(startVoice).toBeDefined();
  let drawn = 0;
  let advanced = false;
  S.langs = { Other: true };
  await startVoice(
    S,
    (args: string[]) => {
      expect(args).toEqual(["setup-languages", '["Other"]', "mai"]);
      return { code: 2, error: "The voice server is not answering." };
    },
    () => {
      drawn += 1;
    },
    () => {
      throw new Error("must not write after refusal");
    },
    () => {
      advanced = true;
    }
  );
  expect(S.saveWhy).toBe("The voice server is not answering.");
  expect(drawn).toBe(1);
  expect(advanced).toBe(false);
});

test("windows-voice-sources-failure: a refused sources save redraws without advancing", async () => {
  S.settings = { sources: [] };
  let drawn = 0;
  let advanced = false;
  await startVoice(
    S,
    () => ({ code: 0 }),
    () => {
      drawn += 1;
    },
    (key: string, value: string[]) => {
      expect([key, value]).toEqual(["sources", ["voice"]]);
      return false;
    },
    () => {
      advanced = true;
    }
  );
  expect(drawn).toBe(1);
  expect(advanced).toBe(false);
});

describe("windows-setup-mai-disclosure", () => {
  it("discloses whole-audio cloud transcription on Microsoft Azure via OpenRouter and reuses or connects OpenRouter", () => {
    const ui = createStepsUI({ LANGS, S });
    S.computer = { capable: false, line: "PC · x64 · 16 GB · 100 GB free" };
    S.voiceKeySet = false;
    const beforeKey = ui.langs();
    expect([
      ui.computer().includes("Microsoft Azure via OpenRouter"),
      ui.computer().includes("ElevenLabs"),
      beforeKey.includes("Life sends whole recordings") &&
        beforeKey.includes("Microsoft Azure via OpenRouter") &&
        beforeKey.includes("zero retention required") &&
        beforeKey.includes("charged by use") &&
        beforeKey.includes("Vocabulary hints may include names") &&
        beforeKey.includes("data-voice-openrouter"),
      beforeKey.includes("ElevenLabs") ||
        beforeKey.includes(";") ||
        beforeKey.includes("—"),
      stepAnswerOf("langs", { S }),
    ]).toStrictEqual([true, false, true, false, null]);

    S.voiceKeySet = true;
    S.flows = {
      voiceDone: {
        at: 1,
        done: true,
        lines: [
          {
            t: "OpenRouter key ready (reusing your existing OpenRouter key)",
            wait: "",
          },
        ],
        running: false,
        why: "",
      },
    };
    const withKey = ui.langs();
    expect([
      withKey.includes("reusing your existing OpenRouter key"),
      withKey.includes("data-voice-openrouter"),
      stepAnswerOf("langs", { S }),
    ]).toStrictEqual([true, false, "Use cloud transcription"]);
  });
});

const parseSetupJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

interface FakeCodexCommandResult {
  aborted?: boolean;
  code: number;
  error: string;
  lines: string[];
  out: string;
}

const awaitFakeAbort = (
  onAbort: () => void,
  signal?: AbortSignal
): Promise<FakeCodexCommandResult> =>
  new Promise((resolve) => {
    signal?.addEventListener(
      "abort",
      () => {
        onAbort();
        resolve({
          aborted: true,
          code: -1,
          error: "Cancelled.",
          lines: [],
          out: "",
        });
      },
      { once: true }
    );
  });

type ClaudeOptions = Parameters<typeof createClaudeLines>[0];
const claudeContext: Record<string, unknown> = { aiPicks, S };
const claudeFlow = (
  options: ClaudeOptions
): {
  flow: {
    at: number;
    lines: ReturnType<typeof createClaudeLines>;
    why: string;
  };
  render: () => string;
  run: () => Promise<boolean>;
} => {
  S.ai = "claude";
  const flow = {
    at: 0,
    done: false,
    lines: createClaudeLines(options),
    running: false,
    why: "",
  };
  S.flows = { ai: flow };
  const ui = createStepsUI(claudeContext);
  return {
    flow,
    render: ui.ai,
    run: (): Promise<boolean> => runFlowSteps(flow, { draw: options.draw }),
  };
};

describe("windows-setup-claude", (): void => {
  it("uses the chosen memory account and offers no unverified agent route", () => {
    S.app = { started: true };
    S.settings = { engine: "claude" };
    const ui = createStepsUI(claudeContext);
    const html = ui.ai();
    expect(html).toContain('data-ai="claude" aria-checked="true"');
    expect(html).toContain("Claude Pro or Max");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("DeepSeek");
    expect(html).not.toContain('data-ai="both"');
    expect(html).toContain("agents send work and context");
    expect(html).toContain("DeepSeek alone is for memory only");
    S.ai = "codex";
    expect(aiCommand()).toStrictEqual(["ai", "codex"]);
    expect(ui.ai()).toContain('data-ai="codex" aria-checked="true"');
  });

  it("cancels the live Claude login and retries only that line on a fresh signal", async () => {
    const started = Promise.withResolvers<void>();
    const calls: string[][] = [];
    let isAborted = false;
    const { flow, render, run } = claudeFlow({
      command: (args, _input, onLine, signal): Promise<{ code: number }> => {
        calls.push(args);
        if (args.at(-1) === "install") {
          onLine("installing");
        } else if (!isAborted) {
          S.openedUrl = "https://example.com/login";
          started.resolve();
          return awaitFakeAbort(() => {
            isAborted = true;
          }, signal);
        }
        return Promise.resolve({ code: signal.aborted ? -1 : 0 });
      },
      draw: () => undefined,
    });
    const first = run();
    await started.promise;
    expect(render()).toContain('data-cancel="ai"');
    expect(render()).toContain("If no tab opens");
    expect(render()).toContain("Open it again");
    expect(stepAnswerOf("ai", claudeContext)).toBeNull();
    flow.lines[flow.at]?.controller?.abort();
    expect(await first).toBe(false);
    expect(isAborted).toBe(true);
    expect(render()).toContain('data-retry="ai"');
    expect(render()).not.toContain("Open it again");
    expect(render()).not.toContain('data-ai="codex" disabled');
    expect(await run()).toBe(true);
    expect(calls).toStrictEqual([
      ["sign-in", "claude", "install"],
      ["sign-in", "claude"],
      ["sign-in", "claude"],
    ]);
    expect(stepAnswerOf("ai", claudeContext)).toBe("Continue");
  });

  it("stops a silent login and offers a choice without switching accounts", async () => {
    const { flow, render, run } = claudeFlow({
      command: (args, _input, _onLine, signal): Promise<{ code: number }> =>
        args.at(-1) === "install"
          ? Promise.resolve({ code: 0 })
          : awaitFakeAbort(() => undefined, signal),
      draw: () => undefined,
      timeoutMs: 1,
    });
    expect(await run()).toBe(false);
    expect(flow.why).toContain("took too long");
    S.app = { started: true };
    S.needsAI = false;
    expect(render()).toContain("Set up Claude later");
    S.needsAI = true;
    expect(render()).not.toContain("Set up Claude later");
    S.needsAI = false;
    expect(render()).toContain("choose another account");
    expect(S.ai).toBe("claude");
    expect(stepAnswerOf("ai", claudeContext)).toBeNull();
  });
});

const handleFakeSignInCodex = async (opts: {
  isFailingSignIn: () => boolean;
  onAbort: () => void;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}): Promise<FakeCodexCommandResult> => {
  opts.onLine?.("installing");
  if (opts.isFailingSignIn()) {
    return await awaitFakeAbort(opts.onAbort, opts.signal);
  }
  opts.onLine?.("signing-in");
  return { code: 0, error: "", lines: [], out: "" };
};

const handleFakeCodexCommand = async (opts: {
  args: string[];
  isFailingSignIn: () => boolean;
  onAbort: () => void;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
}): Promise<FakeCodexCommandResult> => {
  const key = opts.args.join(" ");
  if (key === "sign-in codex") {
    return await handleFakeSignInCodex(opts);
  }
  if (key === "sign-in codex models") {
    return {
      code: 0,
      error: "",
      lines: ['["gpt-6.1-sol","gpt-6.3-astra"]'],
      out: '["gpt-6.1-sol","gpt-6.3-astra"]',
    };
  }
  if (key === "sign-in codex update") {
    opts.onLine?.("updating");
    opts.onLine?.("updated: 0.52.0");
    return {
      code: 0,
      error: "",
      lines: ["updating", "updated: 0.52.0"],
      out: "updating\nupdated: 0.52.0",
    };
  }
  return key === "sign-in codex model gpt-6.3-astra" ||
    key === "sign-in codex remove"
    ? { code: 0, error: "", lines: [], out: "" }
    : { code: 1, error: "unexpected", lines: [], out: "" };
};

const makeCodexHarness = (): {
  calls: string[][];
  codex: ReturnType<typeof createCodexActions>;
  hasAborted: () => boolean;
  setFailSignIn: (isFailing: boolean) => void;
  ui: ReturnType<typeof createStepsUI>;
} => {
  const ui = createStepsUI({ aiPicks, state: S });
  const calls: string[][] = [];
  let isFailingSignIn = true;
  let isAborted = false;
  const codex = createCodexActions({
    command: (
      args: string[],
      _input?: string,
      onLine?: (line: string) => void,
      signal?: AbortSignal
    ): Promise<FakeCodexCommandResult> => {
      calls.push(args);
      return handleFakeCodexCommand({
        args,
        isFailingSignIn: () => isFailingSignIn,
        onAbort: () => {
          isAborted = true;
        },
        onLine,
        signal,
      });
    },
    draw: () => undefined,
    json: parseSetupJson,
    readState: () => Promise.resolve(),
    state: S,
  });
  return {
    calls,
    codex,
    hasAborted: (): boolean => isAborted,
    setFailSignIn: (isFailing: boolean) => {
      isFailingSignIn = isFailing;
    },
    ui,
  };
};

const prepareCodexInstallFlow = (
  codex: ReturnType<typeof createCodexActions>
): {
  aiFlow: {
    at: number;
    cancellable: boolean;
    done: boolean;
    lines: ReturnType<
      typeof createCodexActions
    >["codexLines"] extends () => (infer T)[]
      ? T[]
      : never;
    running: boolean;
    why: string;
  };
  line: ReturnType<
    typeof createCodexActions
  >["codexLines"] extends () => (infer T)[]
    ? T
    : never;
} => {
  S.ai = "codex";
  S.app = { updateChecks: false };
  const [line] = codex.codexLines();
  if (line === undefined) {
    throw new Error("missing codex line");
  }
  const aiFlow = {
    at: 0,
    cancellable: true,
    done: false,
    lines: [line],
    running: true,
    why: "",
  };
  S.flows = { ai: aiFlow };
  return { aiFlow, line };
};

describe("windows-setup-codex-install", (): void => {
  it("streams install progress, supports cancel and retry, and loads compatible models", async (): Promise<void> => {
    const { codex, hasAborted, setFailSignIn, ui } = makeCodexHarness();
    const { aiFlow, line } = prepareCodexInstallFlow(codex);
    expect(ui.ai()).toContain('data-cancel="ai"');
    const cancelledRun = line.run();
    expect(line.wait).toBe("Installing Codex…");
    codex.cancelAiFlow();
    expect([await cancelledRun, hasAborted()]).toStrictEqual([
      { ok: false, why: "Cancelled." },
      true,
    ]);
    setFailSignIn(false);
    const retried = await line.run();
    Object.assign(aiFlow, { done: true, running: false });
    expect([
      retried,
      line.wait,
      ui.ai().includes('data-codex-model="gpt-6.1-sol"'),
      ui.ai().includes('data-codex-model="gpt-6.3-astra"'),
      ui.ai().includes("Automatic update checks are off in Settings."),
    ]).toStrictEqual([{ ok: true }, "Waiting for sign-in…", true, true, true]);
  });
});

describe("windows-setup-codex-management", (): void => {
  it("supports compatible model selection, update and remove", async (): Promise<void> => {
    const { calls, codex } = makeCodexHarness();
    S.ai = "codex";
    const flows: Record<string, unknown> = { ai: { done: true } };
    S.flows = flows;
    const loaded = await codex.loadModels();
    const selected = await codex.selectModel("gpt-6.3-astra");
    const updated = await codex.update();
    expect([
      loaded,
      selected,
      S.codexSelectedModel,
      updated,
      S.codexStatus,
    ]).toStrictEqual([
      true,
      true,
      "gpt-6.3-astra",
      true,
      "Updated Codex to 0.52.0.",
    ]);
    const removed = await codex.remove();
    expect([
      removed,
      S.codexModels,
      S.codexSelectedModel,
      flows.ai,
      S.codexStatus,
      calls.some((args) => args.join(" ") === "sign-in codex update"),
    ]).toStrictEqual([
      true,
      [],
      "",
      undefined,
      "Codex removed. Your sign-in and pending work were kept.",
      true,
    ]);
  });
});

test("windows-answered-page: a refresh dropping the current step still advances toward pairing", () => {
  S.app = { started: true };
  S.ai = "codex";
  S.current = "far";
  S.ints = [{ id: "ai", howFarBack: { picked: "sample" } }];
  expect(live()).not.toContain("far");
  expect(nextStep()).toBe("backup");
  S.hasBackup = true;
  expect(nextStep()).toBe("address");
  S.current = "backup";
  S.backupKey = "sample";
  expect(nextStep()).toBe("address");
  S.backupKey = null;
  expect(live()).not.toContain("backup");
  expect(nextStep()).toBe("address");
  S.current = "address";
  expect(nextStep()).toBe("pair");
});

test("choosing local stops cloud first and stays local if activation fails", async () => {
  const calls: string[][] = [];
  const state = {
    computer: { speech: { model: "ultra" } },
    speechChoice: "v3",
    langs: { English: true },
    settings: { voice: { transcriber: "mai" }, sources: ["voice"] },
    saveWhy: "",
    speechProgress: "",
  };
  let advanced = 0;
  const start = (fails: boolean) =>
    startVoice(
      state,
      (args: string[]) => {
        calls.push(args);
        return fails && args[0] === "install-speech"
          ? { code: 1, error: "Disk full" }
          : { code: 0 };
      },
      () => undefined,
      () => {
        throw new Error("unexpected write");
      },
      () => {
        advanced += 1;
      }
    );
  await start(true);
  expect(calls).toEqual([
    ["setup-languages", '["English"]', "local"],
    ["install-speech", "v3"],
  ]);
  expect(state.saveWhy).toBe("Disk full");
  expect(state.computer.speech.model).toBe("ultra");
  expect(advanced).toBe(0);
  await start(false);
  // Acceptance advances immediately. Only the supervisor can confirm installation.
  expect(state.computer.speech.model).toBe("ultra");
  expect(advanced).toBe(1);
  state.speechChoice = "mai";
  await start(false);
  expect(calls.at(-1)).toEqual(["setup-languages", '["English"]', "mai"]);
});

describe("windows-setup-progress", () => {
  test("a line ending in (NN%) is a determinate share; any other line is a label alone", () => {
    expect(
      progressOf("Downloading speech models… 1.2 of 2.6 GB (46%)")
    ).toEqual({
      label: "Downloading speech models… 1.2 of 2.6 GB",
      pct: 46,
    });
    expect(progressOf("Checking speech files and software…")).toEqual({
      label: "Checking speech files and software…",
      pct: null,
    });
    expect(progressOf("Almost there (120%)").pct).toBe(100);
    expect(progressOf("(12%) at the start").pct).toBeNull();
  });

  test("elapsed time reads m:ss, then h:mm:ss", () => {
    expect(elapsedOf(0)).toBe("0:00");
    expect(elapsedOf(83_000)).toBe("1:23");
    expect(elapsedOf(45 * 60_000)).toBe("45:00");
    expect(elapsedOf(3_723_000)).toBe("1:02:03");
  });

  const ui = (over: Record<string, unknown>) =>
    createStepsUI({
      aiIntegration,
      aiPicks: () => [],
      FAR: [],
      hasEnabledSources: () => true,
      integrationWithId: () => undefined,
      LANGS: ["English"],
      phoneOriginProblem: () => "",
      picked: () => null,
      provider: () => "Life",
      S: Object.assign(S, over),
      sources: () => [],
    });

  test("the speech install shows a fixed progress frame with its clock and Cancel", () => {
    const html = speechStatusOf({
      state: "running",
      line: "Downloading… (3%)",
      since: 1000,
    });
    expect(speechStatusOf({ state: "failed", line: "Disk full" })).toContain(
      "Retry speech setup"
    );
    expect(
      speechStatusOf({ state: "installed", line: "Installed" })
    ).not.toContain("Retry");
    expect(html).toContain('id="progress"');
    expect(html).toContain('data-since="1000"');
    expect(html).toContain('data-cancel="speech"');
    // The frame never carries the line itself: setup.js fills it in place, so a new line redraws nothing.
    expect(html).not.toContain("Downloading");
  });

  test("windows-setup-far-blank: How far back, still reading, says so with a clock, a late note and Skip", () => {
    S.ints = [{ id: "ai", state: "working" }];
    const html = ui({}).far();
    expect(html).toContain("Reading what your sources hold…");
    expect(html).toContain("data-since=");
    expect(html).toContain("data-show-after=");
    expect(html).toContain("data-skip");
  });

  test("a PC Life couldn't read says so instead of reading forever", () => {
    expect(ui({ computer: false }).computer()).toContain(
      "couldn’t read this PC"
    );
  });

  test("windows-setup-far-blank: only a new step plays the entrance, and it never leaves a step hidden", () => {
    const css = readFileSync(
      new URL("setup/setup.css", import.meta.url),
      "utf-8"
    );
    const js = readFileSync(
      new URL("setup/setup.js", import.meta.url),
      "utf-8"
    );
    expect(css).not.toMatch(/\.body > \*\s*\{[^}]*animation/);
    expect(css).toMatch(/\.body\.enter > \*\s*\{[^}]*animation/);
    expect(css).not.toContain("filter: blur");
    expect(js).toContain(
      'setTimeout(() => body.classList.remove("enter"), 700)'
    );
  });
});

describe("windows-setup-closing", () => {
  const ui = () =>
    createStepsUI({
      aiIntegration: () => undefined,
      aiPicks: () => [],
      FAR: [],
      hasEnabledSources: () => true,
      integrationWithId: () => undefined,
      LANGS: ["English"],
      phoneOriginProblem: () => "",
      picked: () => null,
      provider: () => "Life",
      S,
      sources: () => [],
    });

  test("windows-pair-stuck: waiting for the phone has a clock and, after 3 minutes, what to check, a new code and Skip", () => {
    Object.assign(S, {
      app: { started: true },
      pairSince: 5000,
      pairedAtEntry: false,
    });
    const html = ui().pair();
    expect(html).toContain("Waiting for your phone…");
    expect(html).toContain('data-since="5000"');
    expect(html).toContain(`data-show-after="${5000 + 180_000}"`);
    expect(html).toContain("Not paired yet");
    expect(html).toContain("data-code>New code");
    expect(html).toContain("data-pair-later");
  });

  test("the closing screen says what runs now, where Life lives and what's next, with one Done", () => {
    Object.assign(S, {
      done: true,
      app: { phonePaired: true, started: true },
      settings: { sources: ["voice"], voice: { transcriber: "local" } },
    });
    const html = ui().done();
    expect(html).toContain("Life is set up");
    expect(html).toContain("transcribed here on this PC");
    expect(html).toContain("Pair an app…");
    expect(html).toContain("Record a voice note");
    expect(stepAnswerOf("done", { S, sources: () => [] })).toBe("Done");
    S.app = { phonePaired: false, started: true };
    expect(ui().done()).toContain("Pair your iPhone when you’re ready");
  });

  test("windows-pair-stuck: page reads time out, so a hung Life shows as not answering; the closing screen never auto-closes", () => {
    const run = readFileSync(
      new URL("setup/setup-run.js", import.meta.url),
      "utf-8"
    );
    const page = readFileSync(
      new URL("setup/setup.js", import.meta.url),
      "utf-8"
    );
    expect(run).toContain("signal: AbortSignal.timeout(READ_TIMEOUT_MS)");
    expect(page).toContain(
      "Life stopped answering. Right-click the Life icon in the taskbar → Quit Life"
    );
    expect(page).not.toMatch(/setTimeout\(\(\) => \{\s*window\.close\(\)/);
    expect(page).toContain('reportStep("done")');
    // One hung read never holds the others: `/app` lands on its own and checks the phone at once.
    expect(page).toContain('readJson("/app").then(takeApp)');
    expect(page).not.toContain(
      "const [app, settings, integrations] = await Promise.all"
    );
    // A command stream the page no longer shows is aborted on his own moves and when the tab goes, never when the step
    // changes under it (a backup's key, shown only once, must still arrive).
    expect(page).not.toContain("abortStreamsOutside(step)");
    expect(page).toContain("abortStreamsOutside(S.current)");
    // The tray's "Pair an app…" on a paired install stays on the code: nothing ends the setup before start entered it.
    expect(page).toContain('if (!S.started || stepNow() !== "pair" || S.done)');
    expect(page).toContain(
      'addEventListener("pagehide", () => abortStreamsOutside(""))'
    );
  });
});

describe("agent accounts", () => {
  const row = (over: Record<string, unknown>) => ({
    canAddAccount: false,
    canInstall: false,
    canSignIn: false,
    canSignOut: false,
    canUpdate: false,
    enabled: true,
    instanceId: "alpha",
    label: "Alpha",
    ready: true,
    signedIn: false,
    ...over,
  });

  test("never a step of the first setup; only opened from outside", () => {
    S.explicitStep = "";
    expect(live()).not.toContain("agents");
    S.explicitStep = "agents";
    expect(live()).toContain("agents");
  });

  test("each account offers only what T3 says can be done now", () => {
    AGENTS.rows = [
      row({ canSignIn: true, instanceId: "a" }),
      row({
        account: "someone@example.test",
        canAddAccount: true,
        canSignOut: true,
        canUpdate: true,
        instanceId: "b",
        signedIn: true,
      }),
      row({ enabled: false, instanceId: "c", note: "Turned off" }),
    ];
    const page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-sign-in="a"');
    expect(page).not.toContain('data-agent-sign-in="b"');
    expect(page).toContain("Signed in as someone@example.test");
    expect(page).toContain('data-agent-update="b"');
    expect(page).toContain('data-agent-sign-out="b"');
    expect(page).toContain('data-agent-on="c"');
    expect(page).toContain('data-agent-off="a"');
    expect(page).toContain('data-agent-add-account="b"');
    expect(page).not.toContain('data-agent-add-account="a"');
    expect(stepAnswerOf("agents", { S })).toBe("Done");
  });

  test("Install when T3 says so; Sign out asks once, in the row; T3's line beside a signed-in account", () => {
    AGENTS.rows = [
      row({ canInstall: true, instanceId: "a" }),
      row({
        canSignOut: true,
        instanceId: "b",
        note: "Update failed",
        signedIn: true,
      }),
    ];
    AGENTS.signingOut = undefined;
    let page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-install="a"');
    expect(page).toContain("Update failed");
    expect(page).toContain('data-agent-sign-out="b"');
    expect(page).not.toContain("data-agent-leave");
    AGENTS.signingOut = "b";
    page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain('data-agent-leave="b"');
    expect(page).toContain("data-agent-stay");
    AGENTS.signingOut = undefined;
  });

  test("a running sign-in shows T3's code and asks for what he pastes or types back, escaped", () => {
    AGENTS.rows = [row({ canSignIn: true })];
    AGENTS.signIn = {
      instanceId: "alpha",
      step: {
        fields: [{ label: "API key", name: "apiKey", secret: true }],
        flowId: "f",
        phase: "waiting",
        url: "https://sign-in.example.test/?a=1&b=<2>",
        userCode: "ABCD-1234",
      },
    };
    const page = createStepsUI({ LANGS, S }).agents();
    expect(page).toContain("ABCD-1234");
    expect(page).toContain('type="password"');
    expect(page).toContain("data-agent-finish");
    expect(page).toContain("&amp;b=&lt;2&gt;");
    expect(page).not.toContain("data-agent-sign-in");
    AGENTS.signIn = {
      instanceId: "alpha",
      step: { phase: "waiting", terminal: true },
    };
    expect(createStepsUI({ LANGS, S }).agents()).toContain("data-agent-cancel");
    AGENTS.signIn = undefined;
  });

  test("a refusal keeps the agents page's top-level block count constant and hides the empty why wrapper", () => {
    const topBlocks = (html: string) => {
      let depth = 0;
      let count = 0;
      for (const m of html.matchAll(/<(\/?)([a-z0-9-]+)\b[^>]*>/gi)) {
        const closing = m[1] === "/";
        const tag = (m[2] ?? "").toLowerCase();
        if (tag === "input" || tag === "br" || tag === "img" || tag === "hr") {
          continue;
        }
        if (closing) {
          depth -= 1;
        } else {
          if (depth === 0) {
            count += 1;
          }
          depth += 1;
        }
      }
      return count;
    };
    AGENTS.rows = [row({ canSignIn: true })];
    AGENTS.why = "";
    const quiet = createStepsUI({ LANGS, S }).agents();
    expect(quiet).toContain("<div hidden></div>");
    AGENTS.why = "Sign-in refused";
    const refused = createStepsUI({ LANGS, S }).agents();
    expect(refused).not.toContain("<div hidden>");
    expect(refused).toContain("Sign-in refused");
    expect(topBlocks(quiet)).toBe(topBlocks(refused));
    AGENTS.why = "";
  });
});

test('windows-pair-entry (#3742): "Pair an app…" on a paired install stays on the code when the first /app read failed', () => {
  enterPair(null);
  expect(S.pairedAtEntry).toBeUndefined();
  // The first answer only notes the phone already paired: no closing screen, now or on later polls.
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(false);
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(false);
  expect(S.pairedAtEntry).toBe(true);
  // A first setup still ends when the phone pairs.
  enterPair({ phonePaired: false });
  expect(notePhoneOnPairStep({ phonePaired: false, started: true })).toBe(
    false
  );
  expect(notePhoneOnPairStep({ phonePaired: true, started: true })).toBe(true);
});

test("Windows shows public visibility and a separate confirmation for changing a random address", () => {
  const ui = createStepsUI({ S });
  S.web = { name: "abcdef2345.hostedbyme.app" };
  expect(stepAnswerOf("address", { S })).toBe("Keep random address");
  expect(ui.address()).toContain("public certificate logs");
  expect(ui.address()).toContain("Save for pairing");
  S.web = { address: "https://abcdef2345.hostedbyme.app", canChange: true };
  expect(ui.address()).toContain("sign in again");
  expect(ui.address()).not.toContain('data-web="use"');
  S.checkedName = "garden";
  S.webName = "garden";
  expect(ui.address()).toContain("Change address once");
  S.web = { address: "https://garden.hostedbyme.app", canChange: false };
  expect(ui.address()).not.toContain("Check availability");
});
