import { afterEach, describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import {
  AGENTS,
  agentLimitSummaryOf,
  agentsPage,
  aiReadinessOf,
  createCodexActions,
} from "./setup/setup-agents.js";
import { movePageHtml, welcomeMoveHtml } from "./setup/setup-move.js";
import {
  aiCommand,
  aiPicks,
  hasPairedPendantIn,
  isAnswerOff,
  isKnown,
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
  runFlowSteps,
  speechScopeOf,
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

test("only local speech's install changes the model on the page; recognition's leaves its pending check", () => {
  const code = readFileSync(
    new URL("setup/setup.js", import.meta.url),
    "utf-8"
  );
  const takeApp = /function takeApp\(app\) \{.*?\n\}/su.exec(code)?.[0];
  const after = (model: string) => {
    const page = { computer: { speech: { model: null, recheck: "ultra" } } };
    runInNewContext(
      `${takeApp}; takeApp({ speechJob: { state: "installed", model } })`,
      setupVmSandbox({
        followDiagnostics: () => undefined,
        model,
        S: page,
        syncContact: () => undefined,
        watchPhone: () => undefined,
      })
    );
    return page.computer.speech;
  };
  expect(after("recognition")).toEqual({ model: null, recheck: "ultra" });
  expect(after("ultra")).toMatchObject({ model: "ultra", recheck: undefined });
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
    expect(ui.pair()).toContain("Need the phone app?");
    expect(ui.pair()).toContain("iPhone or Android");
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
    {
      AGENTS,
      messaging: { view: {} },
      S,
      voice: { view: {} },
      whatsapp: { view: {} },
    },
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

const startVoiceBody = (() => {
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
  return body;
})();
const startVoice: StartVoiceFn = vmValueOf(
  `async function startVoice(S, command, draw, writeSetting, go) { ${startVoiceBody} }
  startVoice;`,
  { AbortSignal, hasPairedPendantIn, speechScopeOf },
  isStartVoiceFn
);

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

test("windows-setup-languages-limit: a language save that hangs gives the page back and says so", async () => {
  S.langs = { English: true };
  let limitMs = 0;
  const limited = vmValueOf(
    `async function startVoice(S, command, draw, writeSetting, go) { ${startVoiceBody} }
    startVoice;`,
    {
      AbortSignal: {
        timeout: (ms: number) => {
          limitMs = ms;
          return AbortSignal.abort();
        },
      },
      hasPairedPendantIn,
      speechScopeOf,
    },
    isStartVoiceFn
  );
  await limited(
    S,
    () => ({ code: -1, error: "Cancelled." }),
    () => undefined,
    () => {
      throw new Error("must not write after a hang");
    },
    () => {
      throw new Error("must not advance after a hang");
    }
  );
  expect(S.saveWhy).toBe("Life took too long to save that.");
  expect(limitMs).toBe(120_000);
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
  it("names the languages this PC's own transcription doesn't cover, and never says they are fine", () => {
    S.computer = {
      capable: true,
      line: "Sample PC",
      localLanguages: ["English", "French"],
      speech: { model: "ultra", models: ["ultra", "v3"] },
    };
    const savedLangs = S.langs;
    S.langs = { English: true, Thai: true };
    S.speechChoice = "ultra";
    const html = createStepsUI({ LANGS: ["English", "Thai"], S }).langs();
    expect(html).toContain("Life transcribes English and French on this PC.");
    expect(html).toContain("Thai and other languages aren’t supported here");
    expect(html).toContain("may come out wrong or missing");
    expect(html).toContain("No audio leaves this PC.");
    S.langs = savedLangs;
    S.speechChoice = "";
  });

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
        beforeKey.includes("Audio isn’t normally stored after processing.") &&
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
  it("explains access when connecting after deferral without changing drafts", () => {
    const saved = { app: S.app, settings: S.settings };
    try {
      S.app = { started: true };
      S.settings = { aiDeferred: true };
      const html = createStepsUI(claudeContext).ai();
      expect(html).toContain("Full Access");
      expect(html).toContain("won’t turn on reply drafts");
      expect(html).not.toContain("data-draft-replies");
    } finally {
      Object.assign(S, saved);
    }
  });

  it("shows refreshed AI descriptions without platform overrides", () => {
    const saved = S.app;
    const savedDrafts = S.draftReplies;
    try {
      const picks = aiPicks().map((pick) => ({
        ...pick,
        line: `Updated ${pick.name}`,
      }));
      S.app = { setup: { aiPicks: picks }, started: false };
      expect(aiPicks()).toEqual(picks);
      const html = createStepsUI(claudeContext).ai();
      expect(html).toContain("What can agents do without asking?");
      expect(html).toContain("Full Access");
      expect(html).toContain("Ask me first");
      expect(html).toContain('data-agent-access="full"');
      expect(html).toContain('data-agent-access="ask"');
      expect(html).not.toMatch(
        /data-agent-access="full"[^>]*aria-checked="true"/
      );
      expect(html).not.toMatch(
        /data-agent-access="ask"[^>]*aria-checked="true"/
      );
      expect(html).toMatch(/data-draft-replies[^>]* checked/);
      S.draftReplies = false;
      expect(createStepsUI(claudeContext).ai()).not.toMatch(
        /data-draft-replies[^>]* checked/
      );
      expect(html).toContain("Draft my replies");
      expect(html).toContain("Life sends it only after you approve");
      expect(html.indexOf("Draft my replies")).toBeLessThan(
        html.indexOf('data-ai="claude"')
      );
    } finally {
      S.draftReplies = savedDrafts;
      S.app = saved;
    }
  });

  it("uses the chosen memory account, with Claude and DeepSeek under More options", () => {
    S.app = { started: true };
    S.settings = { engine: "claude" };
    const ui = createStepsUI(claudeContext);
    const html = ui.ai();
    // Saved but not known to work: a tap sets it up, and nothing claims it is in use.
    expect(html).toContain('data-ai="claude"');
    expect(html).not.toContain("In use");
    expect(html).not.toContain('role="radio"');
    expect(html).not.toContain("Edit details");
    expect(html).not.toContain("Draft my replies");
    expect(html).toContain("Claude Pro or Max");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("OpenRouter");
    expect(html).toContain("Runs everything, no plan needed");
    expect(html).toContain('data-ai="openrouter"');
    expect(html.indexOf("More options")).toBeGreaterThan(
      html.indexOf('data-ai="openrouter"')
    );
    expect(html.indexOf('data-ai="both"')).toBeGreaterThan(
      html.indexOf("More options")
    );
    expect(html).toContain("runs your memory, voice, Ask Life and agents");
    expect(html).toContain(
      "What you send isn’t normally stored. Some models are marked “May keep a copy”"
    );
    S.ai = "codex";
    expect(aiCommand()).toStrictEqual(["ai", "codex"]);
    expect(ui.ai()).toContain('data-ai="codex"');
    S.ai = "both";
    expect(aiCommand()).toStrictEqual(["ai", "both"]);
    expect(ui.ai()).toContain(
      "On OpenRouter, what you send isn’t normally stored. Some models are marked “May keep a copy”"
    );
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

  it("a failed login shows Life's own words and offers a choice without switching accounts", async () => {
    const { flow, render, run } = claudeFlow({
      command: (args): Promise<{ code: number; error?: string }> =>
        Promise.resolve(
          args.at(-1) === "install"
            ? { code: 0 }
            : {
                code: 1,
                error:
                  "Claude didn’t confirm your sign-in in 10 minutes. Try again.",
              }
        ),
      draw: () => undefined,
    });
    expect(await run()).toBe(false);
    expect(flow.why).toBe(
      "Claude didn’t confirm your sign-in in 10 minutes. Try again."
    );
    S.app = { started: true };
    S.needsAI = false;
    expect(render()).toContain("Set up Claude later");
    S.needsAI = true;
    expect(render()).not.toContain("Set up Claude later");
    S.needsAI = false;
    expect(render()).toContain("Change account");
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
    const models = JSON.stringify([
      { id: "gpt-6.1-sol", name: "gpt-6.1-sol · Mid list price" },
      { id: "gpt-6.3-astra", name: "gpt-6.3-astra · High list price" },
    ]);
    return {
      code: 0,
      error: "",
      lines: [models],
      out: models,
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
  it("streams install progress, supports cancel and retry, and loads models only when asked", async (): Promise<void> => {
    const { calls, codex, hasAborted, setFailSignIn, ui } = makeCodexHarness();
    const { aiFlow, line } = prepareCodexInstallFlow(codex);
    expect(ui.ai()).toContain('data-cancel="ai"');
    const cancelledRun = line.run();
    expect(line.wait).toBe("Installing Codex…");
    codex.cancelAiFlow();
    expect([await cancelledRun, hasAborted()]).toStrictEqual([
      { ok: false, why: "Cancelled. Try again, or press Change account." },
      true,
    ]);
    setFailSignIn(false);
    const retried = await line.run();
    Object.assign(aiFlow, { done: true, running: false });
    expect(calls).not.toContainEqual(["sign-in", "codex", "models"]);
    await codex.loadModels();
    expect([
      retried,
      line.wait,
      ui.ai().includes('data-codex-model="gpt-6.1-sol"'),
      ui.ai().includes('data-codex-model="gpt-6.3-astra"'),
      ui.ai().includes("gpt-6.3-astra · High list price"),
      ui.ai().includes("Automatic update checks are off in Settings."),
    ]).toStrictEqual([
      { ok: true },
      "Waiting for sign-in…",
      true,
      true,
      true,
      true,
    ]);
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

test("windows-answered-page: first-run runs computer -> ai -> computer_screen -> sources -> messaging -> eligible far -> backup -> pair, standalone Connect apps and Backup never reach pair", () => {
  S.app = { started: true };
  S.ai = "codex";
  S.current = "ai";
  expect(nextStep()).toBe("computer_screen");
  expect(live()).toStrictEqual([
    "computer",
    "ai",
    "computer_screen",
    "sources",
    "messaging",
    "backup",
    "pair",
  ]);
  for (const outside of ["langs", "address", "agents"]) {
    expect(live()).not.toContain(outside);
  }
  S.current = "computer_screen";
  expect(nextStep()).toBe("sources");
  S.current = "sources";
  expect(nextStep()).toBe("messaging");
  S.current = "messaging";
  expect(nextStep()).toBe("backup");
  S.current = "backup";
  expect(nextStep()).toBe("pair");
  S.current = "pair";
  expect(nextStep()).toBeNull();

  // Deferred sources -> messaging, as on the Mac.
  S.explicitStep = "sources";
  S.current = "sources";
  expect(nextStep()).toBe("messaging");
  // Messaging -> inline far when reached from Sources, Memory AI is working, a source is connected, and no range is picked.
  S.explicitStep = "messaging";
  S.current = "messaging";
  S.isAfterSources = true;
  S.ints = [
    { id: "ai", state: "working" },
    { group: "sources", id: "google", state: "working" },
  ];
  expect(nextStep()).toBe("far");
  // Direct messaging (not from Sources) ends by itself without entering History.
  S.isAfterSources = false;
  expect(nextStep()).toBeNull();
  // Once a range is picked, Connect apps messaging ends without entering History.
  S.isAfterSources = true;
  S.ints = [
    { group: "sources", id: "google", state: "working" },
    { id: "ai", howFarBack: { picked: "sample" }, state: "working" },
  ];
  expect(nextStep()).toBeNull();
  S.isAfterSources = false;

  // Standalone Backup ends by itself and never reaches Pair, regardless of catalog membership.
  S.explicitStep = "backup";
  S.current = "backup";
  expect(nextStep()).toBeNull();

  // Inline `far` stays live only while active and finishes cleanly afterward.
  S.explicitStep = "far";
  S.current = "far";
  expect(live()).toContain("far");
  expect(nextStep()).toBeNull();

  // Explicitly opening outside-only `address` keeps it live and active.
  S.explicitStep = "address";
  S.current = "address";
  expect(live()).toContain("address");
  expect(stepNow()).toBe("address");
});

test("D6 Windows sources disclose Google unverified/Workspace warning and closing state surfaces langs when voice is absent", () => {
  const intsOf = (): { group?: string; id: string }[] =>
    Array.isArray(S.ints)
      ? S.ints.filter(
          (x: unknown): x is { group?: string; id: string } =>
            typeof x === "object" &&
            x !== null &&
            "id" in x &&
            typeof x.id === "string"
        )
      : [];
  const ui = createStepsUI({
    aiIntegration: () => undefined,
    aiPicks: () => [],
    FAR: [],
    hasEnabledSources: () => true,
    integrationWithId: (id: string) => intsOf().find((x) => x.id === id),
    LANGS,
    phoneOriginProblem: () => "",
    picked: () => null,
    provider: () => "Life",
    S,
    sources: () => intsOf().filter((x) => x.group === "sources"),
  });
  S.ints = [
    {
      group: "sources",
      id: "google",
      name: "Google",
      privacy: "Local tokens.",
      state: "off",
    },
  ];
  S.picked = { google: true };
  const initialGoogle = ui.sources();
  expect(initialGoogle).toContain("permission to send mail");
  expect(initialGoogle).toContain("Connecting sends nothing");
  expect(initialGoogle).toContain("Google Workspace");

  S.ints = [
    {
      group: "sources",
      id: "google",
      name: "Google",
      privacy: "Local tokens.",
      state: "working",
    },
  ];
  const extraGoogle = ui.sources();
  expect(extraGoogle).toContain("permission to send mail");
  expect(extraGoogle).toContain("Connecting sends nothing");
  expect(extraGoogle).toContain("Google Workspace");

  // Paired Windows closing screen does NOT nag about pendant voice transcription when no pendant is paired,
  // AND keeps persistent Sources & Backup chips reachable.
  S.app = { phonePaired: true, started: true, transcriptionStatus: "needed" };
  S.settings = { sources: ["voice"] };
  const closingHtml = ui.done();
  expect(closingHtml).not.toContain("Set up voice transcription");
  expect(closingHtml).toContain('data-open-step="sources">Sources');
  expect(closingHtml).toContain('data-open-step="backup"');
  expect(closingHtml).toContain('data-open-step="computer_screen"');
  expect(closingHtml).toContain('data-open-step="langs">Voice &amp; languages');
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

describe("languages this PC doesn't cover", () => {
  const covered = ["English", "French"];
  const over = (o: Record<string, unknown>) =>
    Object.assign(S, {
      computer: { localLanguages: covered, speech: { model: "ultra" } },
      isCloudForOthers: false,
      langs: { English: true, Other: false, Thai: true },
      settings: { sources: ["voice"] },
      speechChoice: "ultra",
      voiceKeySet: false,
      ...o,
    });
  const ui = createStepsUI({ LANGS, S });
  const askedOf = async () => {
    const calls: string[][] = [];
    await startVoice(
      S,
      (args) => {
        calls.push(args);
        return { code: 0 };
      },
      () => undefined,
      () => {
        throw new Error("unexpected write");
      },
      () => undefined
    );
    return calls;
  };

  test("windows-local-never-cloud: On this PC stays local with a language it doesn't cover, key or not", async () => {
    over({ voiceKeySet: true });
    expect(speechScopeOf(S)).toBe("local");
    expect(ui.langs()).toMatch(/data-only-here aria-pressed="true"/u);
    expect(ui.langs()).not.toContain("use cloud transcription");
    expect(await askedOf()).toEqual([
      ["setup-languages", '["English","Thai"]', "local"],
      ["install-speech", "ultra"],
    ]);
  });

  test("the mixed choice names what leaves, waits for OpenRouter, then installs local speech too", async () => {
    over({ isCloudForOthers: true });
    const page = ui.langs();
    expect(page).toContain(
      "<b>Thai and other unsupported languages</b> use cloud transcription, even if not selected. <b>English and French</b> stay on this PC."
    );
    expect(page).toContain("Microsoft Azure via OpenRouter");
    expect(page).toContain("data-voice-openrouter");
    expect(stepAnswerOf("langs", { S })).toBeNull();
    S.voiceKeySet = true;
    expect(stepAnswerOf("langs", { S })).toBe(
      "Use local and cloud transcription"
    );
    expect(await askedOf()).toEqual([
      ["setup-languages", '["English","Thai"]', "hybrid"],
      ["install-speech", "ultra"],
    ]);
    S.langs = { Other: true };
    expect(ui.langs()).toContain("<b>Unsupported languages</b> use cloud");
  });

  test("with every ticked language covered, there is no mixed choice and a saved one is local", () => {
    over({ isCloudForOthers: true, langs: { English: true } });
    expect(speechScopeOf(S)).toBe("local");
    expect(ui.langs()).not.toContain('data-speech="hybrid"');
  });

  test("hasPairedPendantIn distinguishes paired vs unpaired pendant in S.ints", () => {
    expect(hasPairedPendantIn([])).toBe(false);
    expect(
      hasPairedPendantIn([
        {
          id: "pendant",
          requirements: [{ done: false, kind: "device", what: "pendant" }],
          state: "connecting",
        },
      ])
    ).toBe(false);
    expect(
      hasPairedPendantIn([
        {
          id: "pendant",
          requirements: [{ done: true, kind: "device", what: "pendant" }],
          state: "working",
        },
      ])
    ).toBe(true);
    expect(
      hasPairedPendantIn([
        {
          id: "pendant",
          requirements: [{ done: true, kind: "device", what: "pendant" }],
          state: "off",
        },
      ])
    ).toBe(false);
  });
});

describe("windows-ai-accounts-limits-and-backup", () => {
  it("formats verified provider windows across midnight separately from signed-in state and renders backup states", () => {
    const now = new Date("2026-12-21T22:00:00+01:00");
    expect(
      agentLimitSummaryOf(
        {
          label: "Codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-21T23:30:00+01:00",
            windowDurationMins: 300,
          },
        },
        { locale: "en-US", now, timeZone: "Europe/Paris" }
      )
    ).toContain("Codex reached its 5-hour limit. Resets today at ");

    expect(
      agentLimitSummaryOf(
        {
          label: "Codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-22T01:30:00+01:00",
            windowDurationMins: 300,
          },
        },
        { locale: "en-US", now, timeZone: "Europe/Paris" }
      )
    ).toContain("Codex reached its 5-hour limit. Resets Tue, Dec 22 at ");

    expect(
      agentLimitSummaryOf(
        {
          label: "Claude",
          limit: {
            kind: "weekly",
            resetsAt: "2026-12-28T09:00:00+01:00",
            windowDurationMins: 10_080,
          },
        },
        { locale: "en-US", now, timeZone: "Europe/Paris" }
      )
    ).toContain("Claude reached its weekly limit. Resets Mon, Dec 28 at ");

    const savedRows = AGENTS.rows;
    const savedDraft = AGENTS.backupDraft;
    const savedSignIn = AGENTS.signIn;
    try {
      AGENTS.backupDraft = undefined;
      AGENTS.rows = [
        {
          account: "primary@example.test",
          backupModels: [
            { id: "gpt-6.3-astra", isDefault: true, name: "GPT-6.3-Astra" },
          ],
          canAddAccount: false,
          canInstall: false,
          canRemove: false,
          canSignIn: false,
          canSignOut: true,
          canUpdate: false,
          enabled: true,
          instanceId: "codex",
          label: "Codex",
          limit: {
            kind: "session",
            resetsAt: "2026-12-22T01:30:00Z",
            windowDurationMins: 300,
          },
          ready: true,
          signedIn: true,
        },
        {
          account: "backup@example.test",
          backupModels: [
            { id: "claude-opus-5-5", isDefault: true, name: "Claude Opus 5.5" },
            { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
          ],
          canAddAccount: false,
          canInstall: false,
          canRemove: false,
          canSignIn: false,
          canSignOut: true,
          canUpdate: false,
          enabled: true,
          instanceId: "claudeAgent",
          label: "Claude",
          ready: true,
          signedIn: true,
        },
      ];
      const idle = agentsPage();
      expect(idle).toContain("Signed in as primary@example.test");
      expect(idle).toContain("Codex reached its 5-hour limit. Resets ");
      expect(idle).toContain("Backup account");
      expect(idle).toContain("data-agent-backup-open");
      expect(idle).not.toContain("—");

      AGENTS.backupDraft = {
        confirming: true,
        instanceId: "claudeAgent",
        model: "claude-sonnet-5-5",
      };
      const confirm = agentsPage();
      expect(confirm).toContain(
        "Use Claude · Claude Sonnet 5.5 as your backup agent account?"
      );
      expect(confirm).toContain("conversation context");
      expect(confirm).toContain("plan allowance or paid usage");
      expect(confirm).toContain("Memory stays separate");
      expect(confirm).toContain("data-agent-backup-confirm");
      AGENTS.backupDraft = undefined;
      AGENTS.signIn = {
        instanceId: "claudeAgent",
        step: { phase: "starting" },
      };
      expect(agentsPage()).toContain("Preparing to sign in");
      AGENTS.signIn.delayed = true;
      expect(agentsPage()).toContain("Still waiting for the sign-in link");
      AGENTS.signIn.step = { phase: "waiting", url: "https://example.test/" };
      expect(agentsPage()).not.toContain("Still waiting");
      expect(agentsPage()).toContain("Open it again");
    } finally {
      AGENTS.rows = savedRows;
      AGENTS.backupDraft = savedDraft;
      AGENTS.signIn = savedSignIn;
    }
  });
});

describe("D3 identity confirmation", () => {
  test("aiCommand leaves sleep unchanged on first run", () => {
    S.app = { started: false };
    S.name = "Sam Rivera";
    S.ai = "claude";
    S.youConfirmed = false;
    expect(aiCommand()).toBeNull();
    S.youConfirmed = true;
    expect(aiCommand()).toContain("--never-sleep");
    expect(aiCommand()).toEqual([
      "init",
      "--name",
      "Sam Rivera",
      "--engine",
      "claude",
      "--language",
      "English",
      "--never-sleep",
      "false",
    ]);

    S.draftReplies = false;
    expect(aiCommand()).toContain("--draft-replies");
    S.agentAccess = "ask";
    const askCmd = aiCommand();
    expect(askCmd).toContain("--agent-access");
    expect(askCmd?.[askCmd.indexOf("--agent-access") + 1]).toBe("ask");
    S.agentAccess = "full";
    const fullCmd = aiCommand();
    expect(fullCmd?.[fullCmd.indexOf("--agent-access") + 1]).toBe("full");
    S.ai = null;
    expect(aiCommand(true)).not.toContain("--draft-replies");
    expect(aiCommand(true)).not.toContain("--agent-access");
    S.agentAccess = null;
    S.ai = "claude";
    const hasYouStep = (ui: unknown): ui is { identity: () => string } =>
      typeof ui === "object" &&
      ui !== null &&
      "identity" in ui &&
      typeof ui.identity === "function";
    const ui: unknown = createStepsUI({ S });
    expect(hasYouStep(ui)).toBe(true);
    if (!hasYouStep(ui)) {
      throw new TypeError("missing you step renderer");
    }
    S.computer = { suggestedName: "Sam Rivera" };
    const withSuggestion = ui.identity();
    expect(withSuggestion).toContain("We found this name on your PC.");
    expect(withSuggestion).toContain('label for="email">Email (optional)');
    expect(withSuggestion).toContain("Add phone number (optional)");
    expect(withSuggestion).toContain(
      "Life uses your name, email and phone to know which messages and mail are yours."
    );
    expect(withSuggestion).not.toContain("Keep this PC always on");
    expect(withSuggestion).not.toContain("10% battery");
    expect(withSuggestion).not.toContain("too hot");
    expect(withSuggestion).not.toContain("—");

    S.computer = {};
    expect(ui.identity()).not.toContain("We found this name on your PC.");
  });

  test("fresh AI step disables Choose one until agent access and provider are chosen", () => {
    S.app = { started: false };
    S.current = "ai";
    S.explicitStep = "";
    S.name = "Sam Rivera";
    S.youConfirmed = true;
    S.agentAccess = null;
    S.pendingAi = null;
    S.flows = {};
    S.confirmingDeepSeek = false;
    expect(stepAnswerOf("ai", { S })).toBe("Choose one");
    expect(isAnswerOff()).toBe(true);

    S.agentAccess = "ask";
    expect(stepAnswerOf("ai", { S })).toBe("Ask me first");
    expect(isAnswerOff()).toBe(true);

    S.pendingAi = "claude";
    expect(isAnswerOff()).toBe(false);

    S.agentAccess = "full";
    expect(stepAnswerOf("ai", { S })).toBe("Allow Full Access");
    expect(isAnswerOff()).toBe(false);
  });
});

describe("D4 independent AI readiness follows effective agent selection", () => {
  test("DeepSeek stays memory-only despite unrelated signed-in row, and Claude memory + custom ChatGPT agent shows ready", () => {
    const savedRows = AGENTS.rows;
    try {
      AGENTS.rows = [
        {
          canAddAccount: false,
          canInstall: false,
          canRemove: false,
          canSignIn: false,
          canSignOut: true,
          canUpdate: false,
          enabled: true,
          instanceId: "codex",
          label: "ChatGPT",
          ready: true,
          signedIn: true,
        },
        {
          canAddAccount: false,
          canInstall: false,
          canRemove: false,
          canSignIn: true,
          canSignOut: false,
          canUpdate: false,
          enabled: true,
          instanceId: "claudeAgent",
          label: "Claude",
          ready: false,
          signedIn: false,
        },
      ];

      // 1. DeepSeek with askLife.hasNoAccount: true must stay memory_only even when ChatGPT row is ready.
      const deepSeek = aiReadinessOf(
        {
          ai: "openrouter",
          app: {
            aiOverview: {
              agents: {
                configured: "OpenRouter runs everything, pay as you go",
                effective: "No account",
                hasNoAccount: true,
              },
              askLife: {
                configured: "OpenRouter runs everything, pay as you go",
                effective: "No account",
                hasNoAccount: true,
                source: "memory_only",
              },
              at: "2026-12-21T22:30:00Z",
              memory: { provider: "OpenRouter" },
            },
            started: true,
          },
          flows: { ai: { done: true, running: false } },
          settings: { engine: "openrouter" },
        },
        { state: "working" }
      );
      expect(deepSeek?.memory.kind).toBe("ready");
      expect(deepSeek?.agents.kind).toBe("memory_only");

      // 2. Claude memory + custom ChatGPT agent must show ChatGPT ready even while Claude agent row is signed out.
      const customAgent = aiReadinessOf(
        {
          ai: "claude",
          app: {
            aiOverview: {
              agents: {
                configured: "Chosen by you",
                effective: "Codex",
              },
              askLife: {
                configured: "Chosen by you",
                effective: "Codex",
                instanceId: "codex",
                source: "custom",
              },
              at: "2026-12-21T22:30:00Z",
              choicesAt: "2026-12-21T22:29:00Z",
              memory: { provider: "Claude" },
            },
            started: true,
          },
          flows: { ai: { done: true, running: false } },
          settings: { engine: "claude" },
        },
        { state: "working" }
      );
      expect(customAgent?.memory.kind).toBe("ready");
      expect(customAgent?.agents).toEqual({ kind: "ready", label: "✓ Codex" });

      // 3. Explicitly paused agent service must never claim ready even with a signed-in Claude row.
      AGENTS.rows = [
        {
          enabled: true,
          instanceId: "claudeAgent",
          label: "Claude",
          ready: true,
          signedIn: true,
        },
      ];
      const agentsOff = aiReadinessOf(
        {
          ai: "claude",
          app: {
            aiOverview: {
              agents: {
                configured: "Agents are turned off",
                effective: "Off",
              },
              askLife: {
                configured: "Agents are turned off",
                effective: "Off",
                setup: "paused",
                source: "unset",
              },
              at: "2026-12-21T22:30:00Z",
              memory: { provider: "Claude" },
            },
            started: true,
          },
          flows: { ai: { done: true, running: false } },
          settings: { engine: "claude" },
        },
        { state: "working" }
      );
      expect(agentsOff?.memory.kind).toBe("ready");
      expect(agentsOff?.agents).toEqual({
        detail: "Agents are turned off",
        kind: "not_ready",
        label: "Not ready",
      });
    } finally {
      AGENTS.rows = savedRows;
    }
  });

  test.each(["inherited_setup", "inherited_agents", "custom", "hand_over"])(
    "%s: an account nobody has read yet is being checked, never ready",
    (source) => {
      const savedRows = AGENTS.rows;
      const savedWhy = AGENTS.why;
      const readinessOf = (
        choicesAt?: string,
        isClosing = false,
        engine = "claude"
      ) =>
        aiReadinessOf(
          {
            // A reload keeps no pick: only the saved engine.
            ai: null,
            app: {
              aiOverview: {
                agents: { configured: "c", effective: "Claude" },
                askLife: {
                  configured: "c",
                  effective: "Claude",
                  instanceId: "claudeAgent",
                  source,
                },
                at: "2026-12-21T22:30:00Z",
                ...(choicesAt === undefined ? {} : { choicesAt }),
                memory: { provider: "Claude" },
              },
              started: true,
            },
            flows: {
              ai: {
                done: false,
                running: false,
                why: "Cancelled. Try again, or press Change account.",
              },
            },
            settings: { engine },
          },
          { state: "waiting_on_user", why: "Add credits on OpenRouter." },
          isClosing
        );
      const row = {
        canAddAccount: false,
        canInstall: false,
        canRemove: false,
        canSignIn: true,
        canSignOut: false,
        canUpdate: false,
        enabled: true,
        instanceId: "claudeAgent",
        label: "Claude",
        ready: false,
        signedIn: false,
      };
      const readAt = "2026-12-21T22:29:00Z";
      try {
        AGENTS.rows = undefined;
        expect(readinessOf()?.agents).toEqual({
          kind: "checking",
          label: "Checking agent account…",
        });
        expect(readinessOf(readAt)?.agents).toEqual({
          kind: "ready",
          label: "✓ Claude",
        });

        // A catalog saved before T3 stopped answering says nothing of now.
        const staleAt = "2026-12-21T22:20:00Z";
        expect(readinessOf(staleAt)?.agents.kind).toBe("checking");
        AGENTS.why = "Life could not reach your agents.";
        expect(readinessOf(staleAt)?.agents).toEqual({
          detail: "Life could not reach your agents.",
          kind: "not_ready",
          label: "Not ready",
        });
        expect(readinessOf(readAt)?.agents.kind).toBe("ready");
        AGENTS.why = savedWhy;

        // "Claude and DeepSeek": memory runs on OpenRouter, agents on Claude.
        expect(readinessOf(readAt, false, "openrouter")?.agents.kind).toBe(
          "ready"
        );

        // T3's own row, signed out, wins over an older catalog that still lists it.
        AGENTS.rows = [row];
        for (const at of [undefined, readAt]) {
          expect(readinessOf(at)?.agents).toEqual({
            detail: "Sign in to Claude in AI accounts so Ask Life can run.",
            kind: "not_ready",
            label: "Not ready",
            needsSetup: true,
          });
        }
        // The same row with no sign-in to offer: unread, never called signed out.
        AGENTS.rows = [{ ...row, canSignIn: false }];
        expect(readinessOf()?.agents.detail).toBe(
          "Life couldn’t confirm Claude is ready. Check it in AI accounts."
        );
        AGENTS.rows = [
          { ...row, canSignIn: false, ready: true, signedIn: true },
        ];
        expect(readinessOf()?.agents.kind).toBe("ready");

        // The buttons it names are on the AI page alone.
        expect(readinessOf()?.memory.detail).toContain("Change account");
        expect(readinessOf(readAt, true)?.memory.detail).toBe(
          "Add credits on OpenRouter."
        );
      } finally {
        AGENTS.rows = savedRows;
        AGENTS.why = savedWhy;
      }
    }
  );
});

describe("move-life post-restore screen handoff and welcome fork UX", () => {
  it("keeps computer_screen in live until both screen uses are on and the screen's words can be read", () => {
    expect(S.screenUses).toEqual(["find", "phone"]);
    S.app = { started: true };
    S.settings = {};
    S.screenAccess = { accessibility: "done" };
    S.screenUnread = "";
    expect(isKnown("computer_screen")).toBe(false);

    S.settings = { host: { screenOnPhone: true } };
    expect(isKnown("computer_screen")).toBe(false);

    S.settings = {
      host: { screenOnPhone: true },
      screen: { remembersWords: true },
    };
    S.screenUnread = "fr-FR";
    expect(isKnown("computer_screen")).toBe(false);
    expect(live()).toContain("computer_screen");

    // Answered, it leaves by its own answer; then it is skipped. Windows does not gate screenOnPhone on Accessibility.
    S.screenUnread = "";
    S.screenAccess = { accessibility: "refused" };
    S.current = "computer_screen";
    expect(stepNow()).toBe("computer_screen");
    expect(nextStep()).toBe("sources");
    S.current = "ai";
    expect(isKnown("computer_screen")).toBe(true);
    expect(nextStep()).toBe("sources");
    S.current = "computer";

    // Offloaded satellite Screen Words ignores local OCR.
    S.settings = {
      host: { screenOnPhone: true },
      screen: { remembersWords: true, source: "satellite" },
    };
    S.screenUnread = "fr-FR";
    expect(isKnown("computer_screen")).toBe(true);
  });

  it("hides the redundant footer Start button when the Welcome move fork cards are shown", () => {
    S.app = { started: false };
    S.moveSources = [];
    expect(stepAnswerOf("computer", { S })).toBe("Start");

    S.moveSources = [
      {
        activeHost: null,
        folder: "C:\\Users\\demo\\OneDrive\\LifeBackup",
        hasConfig: true,
        name: "OneDrive",
        repository: "C:\\Users\\demo\\OneDrive\\LifeBackup\\restic",
      },
    ];
    expect(stepAnswerOf("computer", { S })).toBeNull();
    const fork = welcomeMoveHtml(S);
    expect(fork).toContain("<span><b>Start a new Life</b><small>");
    expect(fork).not.toContain("opt-body");

    S.app = { started: true };
    expect(stepAnswerOf("computer", { S })).toBe("Start");
  });

  it("renders Move Life inputs with standard .field structure and plain-English old-computer note", () => {
    S.app = { started: true };
    S.settings = { backup: { repository: "C:\\Backup\\restic" } };
    S.moveMode = "leave";
    const leaveHtml = movePageHtml(S);
    expect(leaveHtml).toContain("Connected Lives");
    expect(leaveHtml).toContain("Unlock password");
    expect(leaveHtml).not.toContain("—");

    S.moveMode = "arrive";
    S.moveSources = [
      {
        activeHost: null,
        folder: "C:\\Backup",
        hasConfig: true,
        name: "OneDrive",
        repository: "C:\\Backup\\restic",
      },
    ];
    const arriveHtml = movePageHtml(S);
    expect(arriveHtml).toContain("<span><b>OneDrive</b><small>");
    expect(arriveHtml).toContain(
      '<div class="field"><label for="move-folder">'
    );
    expect(arriveHtml).toContain('<div class="field"><label for="move-key">');
    expect(arriveHtml).not.toContain("field-lbl");
    expect(arriveHtml).not.toContain("opt-body");
    expect(arriveHtml).toContain("Connected Lives");
    expect(arriveHtml).not.toContain("—");
  });

  it("leaves a PC already set up on Pair, with the screen still off", () => {
    S.app = { started: true };
    S.settings = {};
    S.current = "pair";
    expect(stepNow()).toBe("pair");
    expect(nextStep()).toBeNull();
  });
});
