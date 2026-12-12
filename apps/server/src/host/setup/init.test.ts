import { expect, test } from "bun:test";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../../core/git";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  integrity,
  loadTruth,
  readOwner,
} from "../../memory/identity/read-truth";
import { ownerIn } from "../../records/people-file";
import { voiceServer } from "../../test-data/store-fixtures";
import { changeSetting } from "../settings/settings-gate";
import {
  DEFAULT_OPENROUTER_BUDGET_USD,
  DEFAULT_SOURCES,
  engineChangesOf,
  init,
  initialChangesOf,
  isSetUp,
  normalizePhone,
} from "./init";

test("init makes a new owner's data that validates, commits it, and never runs twice", async () => {
  const parent = mkdtempSync(join(tmpdir(), "life-init-"));
  const data = join(parent, "data");
  await init({ email: ["sam@example.com"], name: "Sam Doe", phone: [] }, data);
  const truth = await loadTruth(data);
  expect(integrity(truth)).toEqual([]);
  expect(ownerIn(truth.people).handles.email).toEqual(["sam@example.com"]);
  expect(truth.me.about).toBe("Sam Doe.");
  expect(git(data, ["log", "--format=%s"]).stdout.toString().trim()).toBe(
    "Life: start"
  );
  // Built whole beside it, then moved in: nothing is left beside it.
  expect(readdirSync(parent)).toEqual(["data"]);
  // What a commit holds: the truth, the first zone, the repo — nothing of what only runs.
  expect(git(data, ["ls-files"]).stdout.toString().trim().split("\n")).toEqual([
    "memory/zones.jsonl",
    "truth/areas.yaml",
    "truth/chats.yaml",
    "truth/me.md",
    "truth/people.yaml",
    "truth/projects/.gitkeep",
  ]);
  expect(
    init({ email: [], name: "Someone Else", phone: [] }, data)
  ).rejects.toThrow("is not empty");
}, 20_000); // eight git runs: seconds on Windows, where a process starts slowly

test("a symlinked data folder keeps its link: the folder it points at is what gets made", async () => {
  const parent = mkdtempSync(join(tmpdir(), "life-init-link-"));
  const target = join(parent, "elsewhere");
  const link = join(parent, "data");
  symlinkSync(target, link);
  await init({ email: [], name: "Sam Doe", phone: [] }, link);
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(isSetUp(target)).toBe(true);
  expect(readdirSync(parent).sort()).toEqual(["data", "elsewhere"]);
}, 20_000);

test("a failure leaves data as it was, and nothing built beside it", () => {
  const parent = mkdtempSync(join(tmpdir(), "life-init-fail-"));
  const data = join(parent, "data");
  // A first zone that can't be written (`toISOString` throws): it fails with the truth already written, before the commit.
  expect(
    init({ email: [], name: "Sam Doe", phone: [] }, data, new Date(Number.NaN))
  ).rejects.toThrow();
  expect(readdirSync(parent)).toEqual([]);
  expect(isSetUp(data)).toBe(false);
}, 20_000);

test("init seeds where he is by the phone's zone first", async () => {
  const data = join(mkdtempSync(join(tmpdir(), "life-init-zone-")), "data");
  const server = voiceServer({
    "/status/live": () => ({ phoneHeartbeat: { timeZone: "Asia/Jakarta" } }),
  });
  try {
    await init({ email: [], name: "Sam Doe", phone: [] }, data);
  } finally {
    server.close();
  }
  const [line] = readFileSync(join(data, "memory", "zones.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(JSON.parse(line ?? "{}").tz).toBe("Asia/Jakarta");
}, 20_000);

test("each engine choice is its own changes: memory on Claude, on OpenRouter, or OpenRouter with the agent service on Claude", () => {
  const agentService = { key: "desk", value: true };
  expect(engineChangesOf("codex")).toStrictEqual(
    engineChangesOf("claude").map((row) =>
      row.key === "engine" ? { key: row.key, value: "codex" } : row
    )
  );
  expect(engineChangesOf("claude")).toEqual([
    agentService,
    { key: "engine", value: "claude" },
    { key: "desk.defaultRuntime", value: null },
  ]);
  const cap = {
    key: "budget.monthlyUsd",
    value: DEFAULT_OPENROUTER_BUDGET_USD,
  };
  expect(engineChangesOf("both")).toEqual([
    agentService,
    { key: "engine", value: "openrouter" },
    { key: "desk.defaultRuntime", value: "claude" },
    cap,
  ]);
  // A budget already set is kept; `initialChangesOf` seeds zero-setup sources (`told-life`, `agent`) once.
  expect(
    initialChangesOf(
      "openrouter",
      { budget: { monthlyUsd: 50 }, sources: ["told-life"] },
      "French"
    )
  ).toEqual([
    agentService,
    { key: "engine", value: "openrouter" },
    { key: "desk.defaultRuntime", value: null },
    { key: "memoryLanguage", value: "French" },
    { key: "sources", value: [...DEFAULT_SOURCES] },
  ]);
  // Phone normalization strips punctuation and requires E.164.
  expect(normalizePhone(" +33 6 12-34-56-78 ")).toBe("+33612345678");
  expect(normalizePhone("0612345678")).toBeUndefined();
});

test("readOwner reads the owner's persisted name, email and phone synchronously from truth/people.yaml", async () => {
  const data = join(mkdtempSync(join(tmpdir(), "life-owner-")), "data");
  expect(readOwner(data)).toBeUndefined();
  await init(
    { email: ["sam@example.com"], name: "Sam Doe", phone: ["+33612345678"] },
    data
  );
  expect(readOwner(data)).toEqual({
    email: "sam@example.com",
    name: "Sam Doe",
    phone: "+33612345678",
  });
}, 20_000);

test("life ai initializes the agent service once; later engine choices preserve its runtime", () => {
  const install = mkdtempSync(join(tmpdir(), "life-engine-"));
  const state = join(install, "state");
  const run = (args: string[]) =>
    Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "../../agent-service/life-entry.ts"),
        ...args,
      ],
      {
        env: {
          ...process.env,
          HOME: install,
          LIFE_MACHINE_DIR: join(install, "machine"),
          LIFE_OWNER_DATA_DIR: join(install, "data"),
          LIFE_STATE_DIR: state,
          NODE_ENV: "",
        },
      }
    ).exitCode;
  const saved = () => {
    const { desk: agentService, engine } = JSON.parse(
      readFileSync(join(state, "settings.json"), "utf8")
    );
    return { engine, runtime: agentService?.defaultRuntime };
  };
  expect(run(["init", "--name", "Ada Example", "--engine", "claude"])).toBe(0);
  expect(run(["ai", "openrouter"])).toBe(0);
  // OpenRouter alone: the agent service's runtime is left out, following the engine (pi).
  expect(saved()).toEqual({ engine: "openrouter", runtime: undefined });
  expect(run(["ai", "both"])).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "claude" });
  expect(
    run([
      "settings",
      "set",
      "engine",
      "claude",
      "--said",
      "use claude",
      "--yes",
    ])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "claude", runtime: "claude" });
  expect(run(["ai", "openrouter"])).toBe(0);
  expect(
    run([
      "settings",
      "set",
      "engine",
      "openrouter",
      "--said",
      "use openrouter",
      "--yes",
    ])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "claude" });
  expect(
    run(["settings", "set", "engine", "codex", "--said", "use codex", "--yes"])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "codex", runtime: "claude" });
  expect(
    run(["settings", "set", "engine", "both", "--said", "use both", "--yes"])
  ).toBe(2);
  expect(run(["ai", "codex"])).toBe(0);
  expect(saved()).toEqual({ engine: "codex", runtime: "claude" });
}, 60_000);

test("ai-preserves-configured-desk: choosing an engine again keeps paused agents and their runtime", async () => {
  const before = readSettings();
  try {
    const agentService = {
      defaultRuntime: "codex" as const,
      off: true,
      runtimes: { codex: { model: "sample" } },
    };
    setSettings({ budget: { monthlyUsd: 40 }, desk: agentService });
    await changeSetting(
      engineChangesOf("claude", readSettings()),
      "setup AI",
      "setup",
      { by: "tap" }
    );
    expect(readSettings().desk).toEqual(agentService);
    expect(readSettings().engine).toBe("claude");
    expect(readSettings().budget).toEqual({ monthlyUsd: 40 });
    expect(engineChangesOf("both", { desk: { runtimes: {} } })).toContainEqual({
      key: "desk.defaultRuntime",
      value: "claude",
    });
    expect(
      engineChangesOf("both", { desk: { off: true, runtimes: {} } })
    ).not.toContainEqual({ key: "desk.defaultRuntime", value: "claude" });
    expect(engineChangesOf("both", { desk: agentService })).not.toContainEqual({
      key: "desk.defaultRuntime",
      value: "claude",
    });
    expect(engineChangesOf("openrouter", { desk: agentService })).toEqual([
      { key: "engine", value: "openrouter" },
      { key: "budget.monthlyUsd", value: DEFAULT_OPENROUTER_BUDGET_USD },
    ]);
  } finally {
    writeSettings(SETTINGS, before);
  }
});
