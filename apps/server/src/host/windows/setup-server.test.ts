import { afterAll, describe, expect, it, spyOn, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  isLoopbackOrigin,
  phonePairProblemOf,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import type { SetupRunner } from "../platform/children";
import { openInBrowser } from "../platform/children";
import { createSetupReporter } from "../setup/setup-reporting";
import { isSetupCommand, serveSetup } from "./setup-server";
import {
  cleanPhone,
  invalidPhone,
  runFlowSteps,
  sourcesAnswerOf,
  stepAnswerOf,
} from "./setup/setup-steps.js";

const SetupAppJson = z
  .object({
    phonePaired: z.boolean(),
    phonePairProblem: z.string().nullable(),
    started: z.boolean(),
    supervised: z.array(z.array(z.string())),
  })
  .loose();

// Setup's page on Windows: its own address (`Host`), the local key and the page's origin, and the one list of commands it
// may run. The page's files and integrations are untested here: they hold no decision of their own.

/** A command that answers lines without running one: the page's protocol, its exit and its error line. */
const fakeRun: SetupRunner = (args, input, onLine) => {
  onLine(`ran ${args.join(" ")}`);
  onLine(input === undefined ? "no input" : "input kept off argv");
  return Promise.resolve({ code: 0 });
};

/** Setup's progress report over a fake switch and network: what it would send, and the switch as it stands. */
const reported: { event: string; properties: Record<string, unknown> }[] = [];
let setupConsent: unknown;
const quietReporter = () =>
  createSetupReporter({
    isFinished: () => false,
    read: () => setupConsent,
    send: (payload) => {
      reported.push(payload);
    },
    write: (value) => {
      setupConsent = value;
    },
  });

const setup = serveSetup(fakeRun, undefined, quietReporter());
const base = setup.url;
const key = localKey();
const setupOrigin = () => {
  const hash = base.indexOf("#");
  return hash === -1 ? base : base.slice(0, hash);
};
const at = (path: string) => new URL(path, setupOrigin());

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
  const app = SetupAppJson.parse(await (await read("/app")).json());
  expect(Object.keys(app).toSorted()).toEqual([
    "activityConfirmations",
    "aiOverview",
    "analyticsSince",
    "backupKeyUnsaved",
    "backupKeyWaitsForPhone",
    "connectorAddress",
    "diagnosticsSince",
    "fullDiskAccess",
    "gatewayCommand",
    "gatewayFingerprint",
    "importRunning",
    "liveVoiceRunning",
    "moveParked",
    "moveUnfinished",
    "nightlyCommand",
    "nightlyEveryMinutes",
    "openAtLogin",
    "owner",
    "phonePairProblem",
    "phonePaired",
    "restartAfterSeconds",
    "settingsFingerprint",
    "setup",
    "showExportRecordings",
    "showTeachVoice",
    "started",
    "startupRegistration",
    "status",
    "storageEncryption",
    "supervised",
    "transcriptionStatus",
    "unlockFromPhone",
    "updateChecks",
    "updateDownloads",
  ]);
  expect(app.startupRegistration).toBe("checking");
  for (const status of ["failed", "registered", "off"] as const) {
    setup.setStartupRegistration(status);
    expect(await (await read("/app")).json()).toMatchObject({
      startupRegistration: status,
    });
  }
  expect(typeof app.started).toBe("boolean");
  expect(app.phonePairProblem).toBeNull();
  const settings = z
    .record(z.string(), z.unknown())
    .parse(await (await read("/settings")).json());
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
  const missingOrigin = await fetch(at("/run"), {
    body: JSON.stringify({ args: ["computer"] }),
    headers: { authorization: `Bearer ${key}` },
    method: "POST",
  });
  expect(missingOrigin.status).toBe(403);
  const foreignGet = await fetch(at("/app"), {
    headers: { authorization: `Bearer ${key}`, origin: "https://example.com" },
  });
  expect(foreignGet.status).toBe(403);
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
    [
      "init",
      "--name",
      "Sam",
      "--engine",
      "claude",
      "--language",
      "English",
      "--never-sleep",
      "true",
    ],
    ["init", "--name", "Sam", "--engine", "claude", "--never-sleep", "false"],
    ["init", "--name", "Sam", "--engine", "claude", "--draft-replies", "false"],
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
    ["sign-in", "codex", "install"],
    ["sign-in", "codex", "update"],
    ["sign-in", "codex", "remove"],
    ["sign-in", "codex", "models"],
    ["sign-in", "codex", "model", "gpt-6.1-sol"],
    ["init", "--name", "Sam", "--engine", "codex"],
    ["init", "--name", "Sam", "--engine", "later"],
    ["sign-in", "claude", "install"],
    ["sign-in", "claude"],
    ["sign-in", "openrouter"],
    ["sign-in", "openrouter", "credits"],
    ["voice", "status"],
    ["setup-languages", JSON.stringify(["English", "Thai"]), "mai"],
    ["connect-google", "sam@example.com"],
    ["backup", "folders"],
    ["bridge", "restart"],
    ["backup", "start", "C:\\Users\\Sam\\OneDrive\\Life"],
    ["move", "discover"],
    ["move", "discover", "C:\\Users\\Sam\\OneDrive"],
    ["move", "status"],
    ["move", "prepare"],
    ["move", "resume"],
    ["move", "restore", "C:\\Users\\Sam\\OneDrive", "--key-stdin"],
    [
      "move",
      "restore",
      "C:\\Users\\Sam\\OneDrive",
      "--key-stdin",
      "--takeover",
    ],
    ["pair", "--link"],
    // His agent accounts on the embedded T3: the ask on stdin, never an argument.
    ["agent-service", "providers"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, true]);
  }
  for (const args of [
    // The page reads these two in process (`GET /app`, `GET /settings`): never a command.
    ["app"],
    ["agent-service", "providers", '{"op":"list"}'],
    ["agent-service", "t3-pair"],
    ["bridge"],
    ["bridge", "remove", "telegram"],
    ["bridge", "restart", "telegram"],
    ["settings"],
    ["init"],
    ["init", "--name"],
    ["init", "--name", "Sam"],
    ["init", "--name", "Sam", "--engine", "later", "--engine", "codex"],
    ["init", "--name", "Sam", "--engine", "gpt"],
    ["ai", "deepseek"],
    ["sign-in", "openai"],
    ["sign-in", "codex", "bogus"],
    ["sign-in", "codex", "model"],
    ["sign-in", "codex", "model", "--flag"],
    ["sign-in", "codex", "model", "   "],
    ["voice", "key", "elevenLabsKey"],
    ["voice", "key", "openaiKey"],
    ["voice", "language-mode", "auto"],
    ["voice", "language-mode", "scribe"],
    ["setup-languages", "[]", "mai"],
    ["setup-languages", JSON.stringify(["English"])],
    ["setup-languages", JSON.stringify(["English"]), "local"],
    ["setup-languages", JSON.stringify(["Bogus"]), "mai"],
    ["setup-languages", JSON.stringify(["English"]), "extra"],
    ["voice", "language-mode", "local"],
    ["voice", "language-mode", "speech"],
    ["backup"],
    ["move"],
    ["move", "restore", "C:\\Users\\Sam\\OneDrive"],
    ["move", "restore", "C:\\Users\\Sam\\OneDrive", "--key-file", "secret.txt"],
    ["move", "delete"],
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
    ["init", "--name", "Sam", "--engine", "claude", "--never-sleep", "yes"],
    ["init", "--name", "Sam", "--engine", "claude", "--draft-replies", "no"],
    ["init", "--name", "Sam", "--engine", "claude", "--never-sleep", "1"],
  ]) {
    expect([args, isSetupCommand(args)]).toEqual([args, false]);
  }
});

test("the shell receives the full pairing fragment as data and exits non-zero without blocking on a modal dialog", async () => {
  const url = "http://127.0.0.1:1/#private-key&step=pair";
  const opened: string[] = [];
  const launch = (args: string[], input: string) => {
    expect(args.join(" ")).not.toContain("private-key");
    expect(args.at(-1)).toContain("UseShellExecute = $true");
    expect(args.at(-1)).not.toContain("MessageBox");
    expect(args.at(-1)).toContain("exit 1");
    opened.push(input);
    return Promise.resolve(0);
  };
  await openInBrowser(url, launch);
  await openInBrowser("file:///wrong.exe", launch);
  expect(opened).toEqual([url]);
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
  for (const suffix of ["?query", "#fragment"]) {
    expect(
      phonePairProblemOf(`https://life.example.test${suffix}`, {
        hasMacLink: false,
        windows: true,
      })
    ).not.toBeNull();
  }
  const linked = { hasMacLink: true, windows: true };
  expect(phonePairProblemOf("http://127.0.0.1:46200", linked)).toBeNull();
  for (const bad of [
    undefined,
    "invalid",
    "http://life.example.test",
    "https://user@life.example.test",
  ]) {
    expect(phonePairProblemOf(bad, linked)).not.toBeNull();
  }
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
    },
    quietReporter()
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
    await postRun(["sign-in", "codex", "models"]);
    expect(mutations).toBe(0);
    await postRun(["backup", "start", "C:\\Users\\Sam\\OneDrive\\Life"]);
    expect(mutations).toBe(1);
    await Promise.all(
      [
        ["sign-in", "codex", "update"],
        ["sign-in", "codex", "model", "gpt-6.1-sol"],
        ["sign-in", "codex", "remove"],
        ["settings", "set", "backfillFrom", '"2025-01-01"', "--setup"],
      ].map((args) => postRun(args))
    );
    const expectedMutations = 5;
    expect(mutations).toBe(expectedMutations);
  } finally {
    local.close();
  }
});

test("setup serves local provider and network marks without remote requests", async () => {
  const marks: [string, string][] = [
    ["/marks/providers/claude.svg", "image/svg+xml"],
    ["/marks/providers/openai.svg", "image/svg+xml"],
    ["/marks/providers/openrouter.svg", "image/svg+xml"],
    ["/marks/providers/deepseek.svg", "image/svg+xml"],
    ["/marks/networks/google.svg", "image/svg+xml"],
    ["/marks/networks/google-drive.svg", "image/svg+xml"],
    ["/marks/networks/onedrive.svg", "image/svg+xml"],
    ["/marks/networks/icloud.svg", "image/svg+xml"],
    ["/marks/networks/whatsapp.png", "image/png"],
  ];
  const results = await Promise.all(
    marks.map(async ([path, expectedType]) => {
      const res = await fetch(at(path));
      return {
        bytes: (await res.arrayBuffer()).byteLength,
        expectedType,
        path,
        status: res.status,
        type: res.headers.get("content-type"),
      };
    })
  );
  for (const r of results) {
    expect(r.status).toBe(200);
    expect(r.type).toContain(r.expectedType);
    expect(r.bytes).toBeGreaterThan(0);
  }
});

test("setup serves setup.js and every module it imports as JavaScript", async () => {
  const results = await Promise.all(
    [
      "/setup.js",
      "/setup-address.js",
      "/setup-agents.js",
      "/setup-actions.js",
      "/setup-handlers.js",
      "/setup-messaging.js",
      "/setup-run.js",
      "/setup-voice.js",
      "/setup-whatsapp.js",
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

const installFakeCodex = async (binDir: string): Promise<void> => {
  const fakeCodex = join(binDir, "codex");
  const execMode = 0o700;
  await writeFile(fakeCodex, "#!/bin/sh\nexit 0\n");
  await chmod(fakeCodex, execMode);
};

const readAppState = async (): Promise<unknown> =>
  await (
    await fetch(at("/app"), {
      headers: { authorization: `Bearer ${key}` },
    })
  ).json();

const loadSetupPageAiRenderer = async (): Promise<{
  renderAi: () => string;
  setApp: (app: unknown) => void;
  stateApp: () => unknown;
}> => {
  const [stateMod, stepsMod] = await Promise.all([
    import("./setup/setup-state.js"),
    import("./setup/setup-steps.js"),
  ]);
  const ui = stepsMod.createStepsUI({
    aiPicks: stateMod.aiPicks,
    S: stateMod.S,
  });
  return {
    renderAi: (): string => ui.ai(),
    setApp: (app: unknown): void => {
      stateMod.S.app = app;
    },
    stateApp: (): unknown => stateMod.S.app,
  };
};

const snapshotSetupChoices = async (page: {
  renderAi: () => string;
  setApp: (app: unknown) => void;
}): Promise<{ catalog: string; html: string }> => {
  const [catalog, app] = await Promise.all([
    fetch(at("/setup-catalog.js")).then((r: Response): Promise<string> =>
      r.text()
    ),
    readAppState(),
  ]);
  page.setApp(app);
  return { catalog, html: page.renderAi() };
};

const measureRefreshAcrossInstall = async (
  binDir: string,
  page: { renderAi: () => string; setApp: (app: unknown) => void }
): Promise<{
  afterCatalog: string;
  afterHtml: string;
  beforeCatalog: string;
  beforeHtml: string;
}> => {
  Bun.env.PATH = binDir;
  const before = await snapshotSetupChoices(page);
  await installFakeCodex(binDir);
  const after = await snapshotSetupChoices(page);
  return {
    afterCatalog: after.catalog,
    afterHtml: after.html,
    beforeCatalog: before.catalog,
    beforeHtml: before.html,
  };
};

const runSetupPageRetryRefreshScenario = async (): Promise<{
  afterCatalog: string;
  afterHtml: string;
  beforeCatalog: string;
  beforeHtml: string;
}> => {
  const prevPath = Bun.env.PATH;
  const binDir = await mkdtemp(join(tmpdir(), "life-setup-codex-"));
  const page = await loadSetupPageAiRenderer();
  const prevApp = page.stateApp();
  try {
    return await measureRefreshAcrossInstall(binDir, page);
  } finally {
    page.setApp(prevApp);
    Bun.env.PATH = prevPath;
    await rm(binDir, { force: true, recursive: true });
  }
};

describe("dynamic /setup-catalog.js and running page AI choices refresh", (): void => {
  it("always offers Codex in /setup-catalog.js and rendered AI choices even when missing from PATH", async (): Promise<void> => {
    const out = await runSetupPageRetryRefreshScenario();
    expect(out.beforeCatalog).toContain('"id":"codex"');
    expect(out.afterCatalog).toContain('"id":"codex"');
    expect(out.beforeHtml).toContain('data-ai="codex"');
    expect(out.afterHtml).toContain('data-ai="codex"');
  });
});

const isAbortablePostRejected = async (
  localUrl: URL,
  bearer: string,
  started: Promise<void>,
  provider: string
): Promise<boolean> => {
  const clientAbort = new AbortController();
  const req = fetch(new URL("/run", localUrl), {
    body: JSON.stringify({
      args:
        provider === "google"
          ? ["connect-google", "reader@example.com"]
          : ["sign-in", provider],
    }),
    headers: { authorization: `Bearer ${bearer}`, origin: localUrl.origin },
    method: "POST",
    signal: clientAbort.signal,
  });
  await started;
  clientAbort.abort();
  let isRejected = false;
  try {
    await req;
  } catch (error) {
    isRejected = error instanceof Error;
  }

  return isRejected;
};

describe("setup POST /run cancellation", (): void => {
  it.each(["codex", "claude", "google"])(
    "aborts %s sign-in when the client cancels",
    async (provider): Promise<void> => {
      const aborted = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const local = serveSetup(
        (_args, _input, _onLine, signal) => {
          started.resolve();
          return new Promise((resolve) => {
            signal?.addEventListener(
              "abort",
              () => {
                aborted.resolve();
                resolve({ code: 1, error: "Cancelled." });
              },
              { once: true }
            );
          });
        },
        undefined,
        quietReporter()
      );
      const localUrl = new URL(local.url);
      const bearer = localUrl.hash.slice(1);
      try {
        const isRejected = await isAbortablePostRejected(
          localUrl,
          bearer,
          started.promise,
          provider
        );
        await aborted.promise;
        expect(isRejected).toBe(true);
      } finally {
        local.close();
      }
    }
  );
});

describe("setup commands that change something", (): void => {
  it.each([
    ["init", "--name", "Sample", "--engine", "later"],
    ["ai", "codex"],
  ])("a hung %s %s ends, and the next try runs", async (...args) => {
    const asked: number[] = [];
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      asked.push(ms);
      return AbortSignal.abort();
    });
    let runs = 0;
    const local = serveSetup(
      (_args, _input, onLine, signal) => {
        runs += 1;
        if (runs > 1) {
          onLine("made-up answer");
          return Promise.resolve({ code: 0 });
        }
        // Hung: only its limit ends it.
        return new Promise((resolve) => {
          const end = () => resolve({ code: 1 });
          if (signal?.aborted === true) {
            end();
          } else {
            signal?.addEventListener("abort", end);
          }
        });
      },
      undefined,
      quietReporter()
    );
    const localUrl = new URL(local.url);
    const post = async () => {
      const answer = await fetch(new URL("/run", localUrl), {
        body: JSON.stringify({ args }),
        headers: {
          authorization: `Bearer ${localUrl.hash.slice(1)}`,
          origin: localUrl.origin,
        },
        method: "POST",
      });
      return await answer.text();
    };
    try {
      expect(await post()).toContain("exit: 1");
      expect(await post()).toContain("made-up answer");
      expect(asked).toContain(300_000);
    } finally {
      timeout.mockRestore();
      local.close();
    }
  });

  it.each([
    ["init", "--name", "Sample", "--engine", "later"],
    ["backup", "start", "C:\\OneDrive"],
    ["settings", "set", "sources", "[]", "--setup"],
    ["voice", "owner-confirm", "{}"],
  ])(
    "%s %s outlives a closed tab, and the reloaded page's next one waits for it",
    async (...args): Promise<void> => {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<void>();
      let running = 0;
      let most = 0;
      let isStopped = false;
      const local = serveSetup(
        async (_args, _input, onLine, signal) => {
          running += 1;
          most = Math.max(most, running);
          signal?.addEventListener("abort", () => {
            isStopped = true;
          });
          started.resolve();
          await release.promise;
          onLine("made-up answer");
          running -= 1;
          ended.resolve();
          return { code: 0 };
        },
        undefined,
        quietReporter()
      );
      const localUrl = new URL(local.url);
      const post = (signal?: AbortSignal) =>
        fetch(new URL("/run", localUrl), {
          body: JSON.stringify({ args }),
          headers: {
            authorization: `Bearer ${localUrl.hash.slice(1)}`,
            origin: localUrl.origin,
          },
          method: "POST",
          signal,
        }).then((r) => r.text());
      try {
        const tab = new AbortController();
        const first = post(tab.signal).catch(() => "tab closed");
        await started.promise;
        tab.abort();
        expect(await first).toBe("tab closed");
        const second = post();
        await Bun.sleep(30);
        expect(isStopped).toBe(false);
        release.resolve();
        await ended.promise;
        expect(await second).toContain("made-up answer");
        expect([isStopped, most]).toEqual([false, 1]);
      } finally {
        release.resolve();
        local.close();
      }
    }
  );
});

test("teach-voice-tab-closed: the voice step's reads stop with the page", async () => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const local = serveSetup(
    (_args, _input, _onLine, signal) => {
      started.resolve();
      return new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          stopped.resolve();
          resolve({ code: 1 });
        });
      });
    },
    undefined,
    quietReporter()
  );
  const localUrl = new URL(local.url);
  const tab = new AbortController();
  try {
    const read = fetch(new URL("/run", localUrl), {
      body: JSON.stringify({
        args: ["voice", "owner-turns", "2026-12-22T10:00:00.000Z"],
      }),
      headers: {
        authorization: `Bearer ${localUrl.hash.slice(1)}`,
        origin: localUrl.origin,
      },
      method: "POST",
      signal: tab.signal,
    }).then(
      (r) => r.text(),
      () => "tab closed"
    );
    await started.promise;
    tab.abort();
    expect(await read).toBe("tab closed");
    await stopped.promise;
  } finally {
    local.close();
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
  expect(cleanPhone(" +33 (6) 12-34-56-78 ")).toBe("+33612345678");
  expect(invalidPhone("")).toBe(false);
  expect(invalidPhone("+33 6 12 34 56 78")).toBe(false);
  expect(invalidPhone("0612345678")).toBe(true);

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
    await runFlowSteps(aiFlow, {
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
  expect(stepAnswerOf("ai", ctx())).toBeNull();

  // Retrying succeeds: flow.done becomes true and Step 3 unlocks "Continue".
  shouldPass = true;
  expect(
    await runFlowSteps(aiFlow, {
      draw: () => {
        draws += 1;
      },
    })
  ).toBe(true);
  expect(aiFlow).toMatchObject({ at: 2, done: true, running: false, why: "" });
  expect(draws).toBeGreaterThan(0);
  expect(stepAnswerOf("ai", ctx())).toBe("Continue");

  // Other step transitions: you (keeps "That's me" visible so the footer disables it while phone is invalid),
  // sources (skip / connect / continue / broken), far (0 sources vs pick), backup.
  expect(stepAnswerOf("identity", ctx({ phone: "bad" }))).toBe("That’s me");
  expect(stepAnswerOf("identity", ctx({ phone: "+1 555 000 0000" }))).toBe(
    "That’s me"
  );
  expect(sourcesAnswerOf([{ id: "google", state: "off" }], {})).toBe(
    "Skip for now"
  );
  expect(
    sourcesAnswerOf([{ id: "google", state: "off" }], { google: true })
  ).toBe("Connect Google");
  expect(
    sourcesAnswerOf([{ id: "source:notes", state: "off" }], {
      "source:notes": true,
    })
  ).toBe("Connect 1");
  expect(
    sourcesAnswerOf([{ id: "google", state: "working" }], { google: true })
  ).toBe("Continue");
  expect(
    sourcesAnswerOf([{ id: "google", state: "broken" }], { google: true })
  ).toBe("Continue, finish 1 later");
  expect(
    sourcesAnswerOf([{ id: "google", state: "waiting_on_user" }], {})
  ).toBe("Continue, finish 1 later");
  expect(stepAnswerOf("far", ctx())).toBe("Continue");
  expect(stepAnswerOf("far", { ...ctx(), hasEnabledSources: () => true })).toBe(
    "Read the last year"
  );
  expect(stepAnswerOf("backup", ctx())).toBeNull();
  expect(
    stepAnswerOf(
      "backup",
      ctx({ folders: [{ name: "OneDrive", path: "C:\\OneDrive" }] })
    )
  ).toBe("Back up here");
  expect(stepAnswerOf("backup", ctx({ backupKey: "secret-key" }))).toBe(
    "I saved it"
  );
});

test("the page reports a step only from its own origin, with the key, and only one of setup's pages", async () => {
  const postEvent = (body: unknown, origin = at("/").origin, bearer = key) =>
    fetch(at("/event"), {
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${bearer}`, origin },
      method: "POST",
    });
  // Opt-in only: neither another step nor Start creates a consent on its own.
  setupConsent = undefined;
  reported.length = 0;
  expect((await postEvent({ step: "ai" })).status).toBe(204);
  expect(reported).toEqual([]);
  expect((await postEvent({ step: "computer" })).status).toBe(204);
  expect(reported).toEqual([]);
  setupConsent = ["11111111-1111-4111-8111-111111111111", 1_700_000_000_000];
  reported.length = 0;
  expect((await postEvent({ step: "ai" }, at("/").origin, "nope")).status).toBe(
    401
  );
  expect((await postEvent({ step: "ai" }, "https://example.com")).status).toBe(
    403
  );
  expect((await postEvent({ step: "Avery's diary" })).status).toBe(400);
  expect(reported).toEqual([]);
  expect((await postEvent({ step: "ai" })).status).toBe(204);
  expect(reported.map((r) => [r.event, r.properties.step])).toStrictEqual([
    ["setup_step", "ai"],
  ]);
});

test("a /run command is reported by its fixed name, its outcome and seconds, never its arguments", async () => {
  setupConsent = ["11111111-1111-4111-8111-111111111111", 1_700_000_000_000];
  reported.length = 0;
  const reply = await fetch(at("/run"), {
    body: JSON.stringify({ args: ["connect-google", "avery@example.com"] }),
    headers: { authorization: `Bearer ${key}`, origin: at("/").origin },
    method: "POST",
  });
  await reply.text();
  const command = reported.find((r) => r.event === "setup_command");
  expect(command?.properties).toMatchObject({
    command: "connect-google",
    outcome: "ok",
    seconds: 0,
  });
  expect(JSON.stringify(reported)).not.toContain("avery");
});

test("setup serves overview-settings.js as JavaScript with strict CSP and guards /status/settings", async () => {
  const script = await fetch(at("/overview-settings.js"));
  expect(script.status).toBe(200);
  expect(script.headers.get("content-type")).toContain("text/javascript");
  expect(script.headers.get("content-security-policy")).toContain(
    "script-src 'self'"
  );
  expect((await script.text()).length).toBeGreaterThan(0);

  expect((await fetch(at("/status/settings"))).status).toBe(401);
  expect(
    (
      await fetch(at("/status/settings"), {
        body: JSON.stringify({ changes: [] }),
        headers: {
          authorization: `Bearer ${key}`,
          origin: "https://example.com",
        },
        method: "POST",
      })
    ).status
  ).toBe(403);
});

test("POST /ui-failure enforces key, own origin, body limit and closed payload schema", async () => {
  const validBody = JSON.stringify({
    at: 1234,
    event: "ui_failure",
    surface: "host_start",
    action: "retry",
    attempt: 2,
  });
  expect(
    (
      await fetch(at("/ui-failure"), {
        body: validBody,
        headers: {
          "content-type": "application/json",
          origin: at("/").origin,
        },
        method: "POST",
      })
    ).status
  ).toBe(401);
  expect(
    (
      await fetch(at("/ui-failure"), {
        body: validBody,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          origin: "https://example.com",
        },
        method: "POST",
      })
    ).status
  ).toBe(403);
  expect(
    (
      await fetch(at("/ui-failure"), {
        body: JSON.stringify({
          at: 1234,
          event: "ui_failure",
          surface: "private_name",
          action: "retry",
          attempt: 1,
        }),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          origin: at("/").origin,
        },
        method: "POST",
      })
    ).status
  ).toBe(400);
  expect(
    (
      await fetch(at("/ui-failure"), {
        body: "x".repeat(1024 * 1024 + 16),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          origin: at("/").origin,
        },
        method: "POST",
      })
    ).status
  ).toBe(413);
  expect(
    (
      await fetch(at("/ui-failure"), {
        body: validBody,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          origin: at("/").origin,
        },
        method: "POST",
      })
    ).status
  ).toBe(204);
});

test("GET and POST /setup-cursor persist allowlisted cursors in isolated MACHINE_DIR, enforce auth/origin, and clear cleanly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-setup-cursor-server-"));
  const isolated = serveSetup(
    fakeRun,
    undefined,
    quietReporter(),
    () => true,
    undefined,
    undefined,
    undefined,
    dir
  );
  const isolatedOrigin = new URL(isolated.url).origin;
  const url = (path: string) => new URL(path, isolatedOrigin);
  try {
    expect((await fetch(url("/setup-cursor"))).status).toBe(401);
    expect(
      (
        await fetch(url("/setup-cursor"), {
          body: JSON.stringify({ step: "sources" }),
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            origin: "http://evil.example",
          },
          method: "POST",
        })
      ).status
    ).toBe(403);
    expect(
      await (
        await fetch(url("/setup-cursor"), {
          headers: { authorization: `Bearer ${key}` },
        })
      ).json()
    ).toEqual({ step: null });
    expect(
      (
        await fetch(url("/setup-cursor"), {
          body: JSON.stringify({ step: "agents" }),
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            origin: isolatedOrigin,
          },
          method: "POST",
        })
      ).status
    ).toBe(400);
    expect(
      (
        await fetch(url("/setup-cursor"), {
          body: JSON.stringify({ step: "sources" }),
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            origin: isolatedOrigin,
          },
          method: "POST",
        })
      ).status
    ).toBe(204);
    expect(
      await (
        await fetch(url("/setup-cursor"), {
          headers: { authorization: `Bearer ${key}` },
        })
      ).json()
    ).toEqual({ step: "sources" });
    expect(
      (
        await fetch(url("/setup-cursor"), {
          body: JSON.stringify({ step: null }),
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            origin: isolatedOrigin,
          },
          method: "POST",
        })
      ).status
    ).toBe(204);
    expect(
      await (
        await fetch(url("/setup-cursor"), {
          headers: { authorization: `Bearer ${key}` },
        })
      ).json()
    ).toEqual({ step: null });
  } finally {
    isolated.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("Windows pauses on arrival of an off request queued behind Start, even if off fails", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const reporter = quietReporter();
  const local = serveSetup(
    async (args) => {
      if (args[3] === "true") {
        started.resolve();
        await release.promise;
        return { code: 0 };
      }
      return { code: 1 };
    },
    undefined,
    reporter
  );
  const url = new URL(local.url);
  const save = (on: boolean) =>
    fetch(new URL("/run", url), {
      body: JSON.stringify({
        args: ["settings", "set", "reporting.setup", String(on), "--setup"],
      }),
      headers: {
        authorization: `Bearer ${url.hash.slice(1)}`,
        origin: url.origin,
      },
      method: "POST",
    });
  setupConsent = [crypto.randomUUID(), 1];
  reported.length = 0;
  try {
    const first = save(true);
    await started.promise;
    const second = save(false);
    await Bun.sleep(30);
    release.resolve();
    expect(await (await first).text()).toContain("exit: 0");
    expect(await (await second).text()).toContain("exit: 1");
    reporter.step("sources");
    expect(reported).toEqual([]);
  } finally {
    release.resolve();
    local.close();
    setupConsent = false;
  }
});

test("the setup page receives a local QR handle without either pairing proof", async () => {
  const local = serveSetup(
    (_args, _input, send) => {
      send(
        "life://pair?life=https%3A%2F%2Flife.example.test&code=ABC123&phoneProof=phone-secret&activityProof=activity-secret"
      );
      return Promise.resolve({ code: 0 });
    },
    undefined,
    quietReporter()
  );
  const url = new URL(local.url);
  const authorization = `Bearer ${url.hash.slice(1)}`;
  const mint = async () => {
    const response = await fetch(new URL("/run", url), {
      method: "POST",
      headers: { authorization, origin: url.origin },
      body: JSON.stringify({ args: ["pair", "--link"] }),
    });
    const output = await response.text();
    expect(output).not.toContain("secret");
    const link = new URL(output.split("\n")[0] ?? "");
    expect(link.searchParams.get("code")).toBe("ABC123");
    return link.searchParams.get("qr") ?? "";
  };
  const get = (handle: string) =>
    fetch(new URL("/qr", url), {
      headers: { authorization, "Life-QR": handle },
    });
  try {
    const first = await mint();
    expect(first).not.toBe("");
    expect(
      (await fetch(new URL("/qr", url), { headers: { "Life-QR": first } }))
        .status
    ).toBe(401);
    expect((await get("wrong")).status).toBe(404);
    const answer = await get(first);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const svg = await answer.text();
    expect(svg).toContain("<svg");
    expect(svg).not.toContain("secret");
    expect(await (await get(first)).text()).toBe(svg);
    expect(await mint()).not.toBe(first);
    expect((await get(first)).status).toBe(404);
  } finally {
    local.close();
  }
});
