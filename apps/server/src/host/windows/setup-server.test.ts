import { afterAll, expect, test } from "bun:test";
import {
  isLoopbackOrigin,
  phonePairProblemOf,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import type { SetupRunner } from "./children";
import { openInBrowser } from "./children";
import { isSetupCommand, serveSetup } from "./setup-server";

// Setup's page on Windows: its own address (`Host`), the local key and the page's origin, and the one list of commands it
// may run. The page's files, the integrations and the QR are untested here: they hold no decision of their own.

/** A command that answers lines without running one: the page's protocol, its exit and its error line. */
const fakeRun: SetupRunner = async (args, input, onLine) => {
  await Bun.sleep(0);
  onLine(`ran ${args.join(" ")}`);
  onLine(input === undefined ? "no input" : "input kept off argv");
  return { code: 0 };
};

const setup = serveSetup(fakeRun);
const base = setup.url;
const key = localKey();
const at = (path: string) => new URL(path, base.split("#")[0] as string);

afterAll(() => setup.close());

test("another name on loopback is refused: DNS rebinding reaches nothing", async () => {
  const page = await fetch(base, { headers: { host: "life.example:1" } });
  expect(page.status).toBe(421);
});

test("an API call with no key, or the wrong one, is refused", async () => {
  const withoutKey = await Promise.all(
    ["/integrations", "/app", "/settings"].map(async (path) => [
      path,
      (await fetch(at(path))).status,
    ])
  );
  expect(withoutKey).toEqual([
    ["/integrations", 401],
    ["/app", 401],
    ["/settings", 401],
  ]);
  const wrong = await fetch(at("/integrations"), {
    headers: { authorization: "Bearer nope" },
  });
  expect(wrong.status).toBe(401);
});

// `life app` and `life settings` read in the page's own process: two fewer children every three seconds.
test("the app's answer and the settings come back as JSON, with the key", async () => {
  const read = (path: string) =>
    fetch(at(path), { headers: { authorization: `Bearer ${key}` } });
  const app = (await (await read("/app")).json()) as {
    phonePaired: boolean;
    started: boolean;
    supervised: string[][];
  };
  expect(Object.keys(app).toSorted()).toEqual([
    "gatewayFingerprint",
    "nightlyEveryMinutes",
    "openAtLogin",
    "owner",
    "phonePairProblem",
    "phonePaired",
    "restartAfterSeconds",
    "settingsFingerprint",
    "setup",
    "started",
    "status",
    "supervised",
    "updateChecks",
  ]);
  expect(typeof app.started).toBe("boolean");
  const settings = (await (await read("/settings")).json()) as object;
  expect(typeof settings).toBe("object");
});

test("a command outside setup's list is refused", async () => {
  const refused = await Promise.all(
    [["memory", "nightly"], ["voice", "run"], []].map(async (args) => {
      const answer = await fetch(at("/run"), {
        body: JSON.stringify({ args }),
        headers: { authorization: `Bearer ${key}`, origin: at("/").origin },
        method: "POST",
      });
      return [args, answer.status];
    })
  );
  expect(refused).toEqual([
    [["memory", "nightly"], 403],
    [["voice", "run"], 403],
    [[], 403],
  ]);
});

test("a POST from another page is refused: only setup's own origin runs a command", async () => {
  const refused = await fetch(at("/run"), {
    body: JSON.stringify({ args: ["computer"] }),
    headers: { authorization: `Bearer ${key}`, origin: "https://example.com" },
    method: "POST",
  });
  expect(refused.status).toBe(403);
});

test("a command's lines stream in as they come, then its exit", async () => {
  const ran = await fetch(at("/run"), {
    body: JSON.stringify({
      args: ["connect-google", "sam@example.com"],
      input: "a-key",
    }),
    headers: { authorization: `Bearer ${key}`, origin: at("/").origin },
    method: "POST",
  });
  expect(ran.status).toBe(200);
  expect((await ran.text()).trimEnd().split("\n")).toEqual([
    "ran connect-google sam@example.com",
    "input kept off argv",
    "exit: 0",
  ]);
});

test("setup runs these commands and no others", () => {
  for (const args of [
    ["computer"],
    ["settings", "set", "backfillFrom", '"2025-01-01"', "--setup"],
    ["settings", "set", "sources", '["voice"]', "--setup"],
    ["init", "--name", "Sam", "--engine", "claude", "--language", "English"],
    [
      "init",
      "--name",
      "Sam",
      "--engine",
      "both",
      "--email",
      "sam@example.com",
      "--phone",
      "+15550000000",
    ],
    ["ai", "openrouter"],
    ["ai", "codex"],
    ["sign-in", "codex"],
    ["init", "--name", "Sam", "--engine", "codex"],
    ["sign-in", "claude", "install"],
    ["sign-in", "claude"],
    ["sign-in", "openrouter"],
    ["voice", "key", "elevenLabsKey"],
    ["voice", "status"],
    ["voice", "start"],
    ["setup-languages", JSON.stringify(["English", "Thai"])],
    ["connect-google", "sam@example.com"],
    ["backup", "folders"],
    ["backup", "start", "C:\\Users\\Sam\\OneDrive\\Life"],
    ["pair", "--link"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, true]);
  }
  for (const args of [
    // The page reads these two in process (`GET /app`, `GET /settings`): never a command.
    ["app"],
    ["settings"],
    ["init"],
    ["init", "--name"],
    ["init", "--name", "Sam", "--engine", "gpt"],
    ["ai", "deepseek"],
    ["sign-in", "openai"],
    ["voice", "key", "openaiKey"],
    ["voice", "language-mode", "auto"],
    ["voice", "language-mode", "scribe"],
    ["setup-languages", "[]"],
    ["setup-languages", JSON.stringify(["Bogus"])],
    ["setup-languages", JSON.stringify(["English"]), "extra"],
    ["voice", "language-mode", "local"],
    ["voice", "language-mode", "speech"],
    ["backup"],
    ["pair"],
    ["settings", "get"],
    // The whole-file write is gone; setup changes only its own keys, as setup.
    ["settings", "set", '{"backfillFrom":"2025-01-01"}'],
    ["settings", "set", "engine", '"codex"', "--setup"],
    ["settings", "set", "backfillFrom", '"2025-01-01"'],
    ["import", "C:\\Users\\Sam\\Downloads\\chat.txt"],
    ["import", "a", "b"],
    ["export", "C:\\tmp"],
    ["config", "set"],
    ["init", "--name", "Sam", "--engine", "claude", "--unknown", "value"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, false]);
  }
});

test("opening the page hands back the browser's exit, so a start that leaves at once still opens it", () => {
  const url = "http://127.0.0.1:1/#key";
  const browser = Promise.resolve();
  const opened: string[][] = [];
  const exited = openInBrowser(url, (args) => {
    opened.push(args);
    return { exited: browser };
  });
  expect(opened).toEqual([["explorer.exe", url]]);
  expect(exited).toBe(browser);
});

test("Windows phone pairing refuses loopback and non-HTTPS origins while macOS and remote HTTPS origins pass", () => {
  for (const origin of [
    "http://127.0.0.1:46200",
    "https://127.0.0.1:46200",
    "http://127.1:46200",
    "http://localhost:46200",
    "https://localhost.:46200",
    "https://sub.localhost:46200",
    "https://sub.localhost.:46200",
    "http://0.0.0.0:46200",
    "https://[::]:46200",
    "http://[::1]:46200",
    "https://[::ffff:127.0.0.1]:46200",
  ]) {
    expect([origin, isLoopbackOrigin(origin)]).toEqual([origin, true]);
    expect(
      phonePairProblemOf(origin, { hasMacLink: false, windows: true })
    ).not.toBeNull();
  }
  // A public domain starting with "127." is NOT a loopback IP.
  expect(isLoopbackOrigin("https://127.example.com")).toBe(false);
  expect(
    phonePairProblemOf("https://127.example.com", {
      hasMacLink: false,
      windows: true,
    })
  ).toBeNull();
  expect(
    phonePairProblemOf("http://life.example.test", {
      hasMacLink: false,
      windows: true,
    })
  ).toContain("https://");
  expect(
    phonePairProblemOf("https://life.example.test", {
      hasMacLink: false,
      windows: true,
    })
  ).toBeNull();
  // macOS (with or without Mac link) can pair over loopback.
  expect(
    phonePairProblemOf("http://127.0.0.1:46200", {
      hasMacLink: true,
      windows: false,
    })
  ).toBeNull();
  expect(
    phonePairProblemOf(undefined, { hasMacLink: false, windows: true })
  ).toContain("connector is off");
});

test("setup server invokes onMutate after mutating commands and skips read-only commands", async () => {
  let mutations = 0;
  const local = serveSetup(
    () => Promise.resolve({ code: 0 }),
    () => {
      mutations += 1;
    }
  );
  const bearer = new URL(local.url).hash.slice(1);
  const localUrl = new URL(local.url);
  localUrl.hash = "";
  const postRun = (args: string[]) =>
    fetch(new URL("/run", localUrl), {
      body: JSON.stringify({ args }),
      headers: {
        authorization: `Bearer ${bearer}`,
        origin: localUrl.origin,
      },
      method: "POST",
    }).then((r) => r.text());
  try {
    await postRun(["backup", "folders"]);
    expect(mutations).toBe(0);
    await postRun(["backup", "start", "C:\\Users\\Sam\\OneDrive\\Life"]);
    expect(mutations).toBe(1);
    await postRun([
      "settings",
      "set",
      "backfillFrom",
      '"2025-01-01"',
      "--setup",
    ]);
    expect(mutations).toBe(2);
  } finally {
    local.close();
  }
});

test("setup serves setup.js and every module it imports as JavaScript", async () => {
  const results = await Promise.all(
    [
      "/setup.js",
      "/setup-run.js",
      "/setup-state.js",
      "/setup-steps.js",
      "/setup-catalog.js",
    ].map(async (path) => {
      const res = await fetch(at(path));
      return {
        length: (await res.text()).length,
        status: res.status,
        type: res.headers.get("content-type"),
      };
    })
  );
  for (const r of results) {
    expect(r.status).toBe(200);
    expect(r.type).toContain("text/javascript");
    expect(r.length).toBeGreaterThan(0);
  }
});

test("Windows setup flow sets flow.done on completion and unlocks AI Continue, voice key field, and step answers", async () => {
  interface FlowLine {
    run: () => boolean | Promise<boolean>;
    why: string;
  }
  interface Flow {
    at: number;
    done: boolean;
    lines: FlowLine[];
    running: boolean;
    why: string;
  }
  const mod = (await import(
    new URL("./setup/setup-steps.js", import.meta.url).href
  )) as {
    cleanPhone: (raw: string) => string;
    invalidPhone: (raw: string) => boolean;
    runFlowSteps: (
      flow: Flow,
      opts: {
        before?: () => Promise<string>;
        draw: () => void;
        onStartLine?: () => void;
      }
    ) => Promise<boolean>;
    sourcesAnswerOf: (
      list: { id: string; state: string }[],
      picked: Record<string, boolean>
    ) => string | null;
    stepAnswerOf: (
      id: string,
      ctx: {
        FAR: string[];
        S: Record<string, unknown>;
        aiIntegration: () =>
          | { howFarBack?: { choices: { from: string; pick?: boolean }[] } }
          | undefined;
        hasEnabledSources: () => boolean;
        picked: () => { from: string } | null;
        sources: () => { id: string; state: string }[];
      }
    ) => string | null;
  };

  expect(mod.cleanPhone(" +33 (6) 12-34-56-78 ")).toBe("+33612345678");
  expect(mod.invalidPhone("")).toBe(false);
  expect(mod.invalidPhone("+33 6 12 34 56 78")).toBe(false);
  expect(mod.invalidPhone("0612345678")).toBe(true);

  let draws = 0;
  let shouldPass = false;
  const aiFlow: Flow = {
    at: 0,
    done: false,
    lines: [
      { run: () => true, why: "first failed" },
      { run: () => shouldPass, why: "second failed" },
    ],
    running: false,
    why: "",
  };
  const ctx = (overrides: Record<string, unknown> = {}) => ({
    aiIntegration: () => ({
      howFarBack: {
        choices: [
          { from: "2026-09-01" },
          { from: "2025-12-01", pick: true },
          { from: "2020-01-01" },
        ],
      },
    }),
    FAR: ["Read the last 3 months", "Read the last year", "Read everything"],
    hasEnabledSources: () => false,
    picked: () => ({ from: "2025-12-01" }),
    S: {
      backupKey: null,
      flows: { ai: aiFlow },
      folders: [],
      name: "Sam",
      phone: "",
      picked: {},
      voiceKeySet: false,
      ...overrides,
    },
    sources: () => [{ id: "google", state: "off" }],
  });

  // Failing line stops the flow with done === false; Step 3 shows no Continue yet.
  expect(
    await mod.runFlowSteps(aiFlow, {
      draw: () => {
        draws += 1;
      },
    })
  ).toBe(false);
  expect(aiFlow).toMatchObject({
    at: 1,
    done: false,
    running: false,
    why: "second failed",
  });
  expect(mod.stepAnswerOf("ai", ctx())).toBeNull();

  // Retrying succeeds: flow.done becomes true and Step 3 unlocks "Continue".
  shouldPass = true;
  expect(
    await mod.runFlowSteps(aiFlow, {
      draw: () => {
        draws += 1;
      },
    })
  ).toBe(true);
  expect(aiFlow).toMatchObject({ at: 2, done: true, running: false, why: "" });
  expect(draws).toBeGreaterThan(0);
  expect(mod.stepAnswerOf("ai", ctx())).toBe("Continue");

  // Other step transitions: you (phone validation), sources (skip / connect / continue / broken), far (0 sources vs pick), backup.
  expect(mod.stepAnswerOf("you", ctx({ phone: "bad" }))).toBeNull();
  expect(mod.stepAnswerOf("you", ctx({ phone: "+1 555 000 0000" }))).toBe(
    "That’s me"
  );
  expect(mod.sourcesAnswerOf([{ id: "google", state: "off" }], {})).toBe(
    "Skip for now"
  );
  expect(
    mod.sourcesAnswerOf([{ id: "google", state: "off" }], { google: true })
  ).toBe("Connect 1");
  expect(
    mod.sourcesAnswerOf([{ id: "google", state: "working" }], { google: true })
  ).toBe("Continue");
  expect(
    mod.sourcesAnswerOf([{ id: "google", state: "broken" }], { google: true })
  ).toBe("Continue, fix 1 later");
  expect(mod.stepAnswerOf("far", ctx())).toBe("Continue");
  expect(
    mod.stepAnswerOf("far", { ...ctx(), hasEnabledSources: () => true })
  ).toBe("Read the last year");
  expect(mod.stepAnswerOf("backup", ctx())).toBe("Skip for now");
  expect(
    mod.stepAnswerOf(
      "backup",
      ctx({ folders: [{ name: "OneDrive", path: "C:\\OneDrive" }] })
    )
  ).toBe("Back up here");
  expect(mod.stepAnswerOf("backup", ctx({ backupKey: "secret-key" }))).toBe(
    "I saved it"
  );
});
