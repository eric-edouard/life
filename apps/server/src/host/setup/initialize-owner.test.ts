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

import {
  runSelectionOf,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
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
import { providerOf } from "../../models/llm";
import { ownerIn } from "../../records/people-file";
import { voiceServer } from "../../test-data/store-fixtures";
import { changeSetting, deferInitialAI } from "../settings/settings-gate";
import {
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
  await expect(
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

test("a failure leaves data as it was, and nothing built beside it", async () => {
  const parent = mkdtempSync(join(tmpdir(), "life-init-fail-"));
  const data = join(parent, "data");
  // A first zone that can't be written (`toISOString` throws): it fails with the truth already written, before the commit.
  await expect(
    init({ email: [], name: "Sam Doe", phone: [] }, data, new Date(Number.NaN))
  ).rejects.toThrow();
  expect(readdirSync(parent)).toEqual([]);
  expect(isSetUp(data)).toBe(false);
}, 20_000);

test("init seeds where he is by the phone's zone first", async () => {
  const data = join(mkdtempSync(join(tmpdir(), "life-init-zone-")), "data");
  const server = voiceServer({
    "/status/live": () => ({ phoneHeartbeats: [{ timeZone: "Asia/Jakarta" }] }),
  });
  try {
    await init({ email: [], name: "Sam Doe", phone: [] }, data);
  } finally {
    server.close();
  }
  const [line] = readFileSync(join(data, "memory", "zones.jsonl"), "utf8")
    .trim()
    .split("\n");
  const parsed: unknown = JSON.parse(line ?? "{}");
  expect(parsed).toMatchObject({ tz: "Asia/Jakarta" });
}, 20_000);

test("each engine choice is its own changes: memory on Claude, on OpenRouter, or OpenRouter with the agent service on its own choice", () => {
  const agentService = { key: "agentService", value: true };
  expect(engineChangesOf("codex")).toStrictEqual(
    engineChangesOf("claude").map((row) =>
      row.key === "engine" ? { key: row.key, value: "codex" } : row
    )
  );
  expect(engineChangesOf("claude")).toEqual([
    agentService,
    { key: "engine", value: "claude" },
  ]);
  const cap = {
    key: "budget.monthlyUsd",
    value: providerOf("openrouter").defaultMonthlyBudgetUsd,
  };
  expect(engineChangesOf("both")).toEqual([
    agentService,
    { key: "engine", value: "openrouter" },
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
    { key: "messaging.agentReplies", value: true },
    { key: "memoryLanguage", value: "French" },
    { key: "sources", value: [...DEFAULT_SOURCES] },
  ]);
  const optedOut = initialChangesOf(
    "claude",
    { sources: [] },
    undefined,
    undefined,
    { draftReplies: false }
  );
  expect(optedOut).toContainEqual(agentService);
  expect(optedOut.filter((c) => c.key === "messaging.agentReplies")).toEqual([
    { key: "messaging.agentReplies", value: false },
  ]);
  expect(
    initialChangesOf("later", { sources: [] }, undefined, undefined, {
      draftReplies: true,
    }).map((c) => c.key)
  ).toEqual(["sources"]);
  // An install that already chose about agents, on or off, keeps its automation as it is; so does choosing AI again.
  for (const kept of [{}, { off: true }]) {
    expect(
      initialChangesOf("claude", { agentService: kept, sources: [] }).map(
        (c) => c.key
      )
    ).toEqual(["engine", "sources"]);
  }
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

test("ai-preserves-configured-agent-service: choosing an engine again keeps paused agents and their runtime", async () => {
  const before = readSettings();
  try {
    const agentService = {
      defaultSelection: { instanceId: "codex", model: "sample" },
      off: true,
    };
    setSettings({ agentService, budget: { monthlyUsd: 40 } });
    await changeSetting(
      engineChangesOf("claude", readSettings()),
      "setup AI",
      "setup",
      { by: "tap" },
      "claude"
    );
    expect(readSettings().agentService).toEqual(agentService);
    expect(readSettings().engine).toBe("claude");
    expect(readSettings().budget).toEqual({ monthlyUsd: 40 });
    // His agents' choice is his pick from T3's catalog: no engine pick names one.
    for (const prev of [{ agentService: {} }, { agentService }]) {
      expect(
        engineChangesOf("both", prev).some((c) =>
          c.key.startsWith("agentService.")
        )
      ).toBe(false);
    }
    expect(engineChangesOf("openrouter", { agentService })).toEqual([
      { key: "engine", value: "openrouter" },
      {
        key: "budget.monthlyUsd",
        value: providerOf("openrouter").defaultMonthlyBudgetUsd,
      },
    ]);
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("AI setup keeps a pause or agent preferences saved while it waits to write", async () => {
  const before = readSettings();
  try {
    for (const agentService of [
      { off: true },
      { setupProvider: "codex" as const, keepAwake: false },
      { keepAwake: false },
    ]) {
      setSettings({ agentService: null, budget: null });
      const choosing = changeSetting(
        engineChangesOf("openrouter", readSettings()),
        "setup AI",
        "setup",
        { by: "tap" },
        "openrouter"
      );
      // The gate has read the defaults but has not taken the settings lock.
      setSettings({ agentService, budget: { monthlyUsd: 7 } });
      const written = await choosing;
      const saved = readSettings();
      expect(saved.agentService).toEqual(
        agentService.off === true || agentService.setupProvider !== undefined
          ? agentService
          : { ...agentService, setupProvider: "pi" }
      );
      expect(saved.budget).toEqual({ monthlyUsd: 7 });
      expect(saved.engine).toBe("openrouter");
      expect(written.map(({ key }) => key)).toEqual(["engine"]);
    }
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("first setup preserves a drafting opt-out saved with an intervening agent choice", async () => {
  const before = readSettings();
  try {
    setSettings({ agentService: null });
    const changes = initialChangesOf("claude", readSettings());
    setSettings({
      agentService: { off: true },
      messaging: { ...before.messaging, agentReplies: false },
    });
    await changeSetting(changes, "setup AI", "setup", { by: "tap" }, "claude");
    expect(readSettings().messaging.agentReplies).toBe(false);
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("first setup saves the drafting switch together with the agent choice", async () => {
  const before = readSettings();
  try {
    for (const draftReplies of [false, true]) {
      setSettings({ agentService: null });
      await changeSetting(
        initialChangesOf("claude", readSettings(), undefined, undefined, {
          draftReplies,
        }),
        "setup AI",
        "setup",
        { by: "tap" },
        "claude"
      );
      expect(readSettings().messaging.agentReplies).toBe(draftReplies);
    }
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("a fresh setup or explicit retry binds main and workers to the chosen subscription only", async () => {
  const before = readSettings();
  try {
    setSettings({ agentService: null });
    for (const [choice, driver] of [
      ["codex", "codex"],
      ["claude", "claudeAgent"],
      ["both", "claudeAgent"],
      ["openrouter", "pi"],
    ] as const) {
      await changeSetting(
        engineChangesOf(choice, readSettings()),
        "setup AI",
        "setup",
        { by: "tap" },
        choice
      );
      expect(selectionOf({})?.instanceId).toBe(driver);
      expect(selectionOf({ role: "main" })?.instanceId).toBe(driver);
      expect(
        runSelectionOf({
          runtime: driver,
          role: "main",
          model: null,
          options: null,
        }).setupProvider
      ).toBe(driver);
    }
    const roleSelections = {
      main: { instanceId: "specific", model: "chosen" },
    };
    setSettings({ agentService: { roleSelections } });
    await changeSetting(
      engineChangesOf("codex", readSettings()),
      "setup AI",
      "setup",
      { by: "tap" },
      "codex"
    );
    expect(selectionOf({ role: "main" })).toEqual(roleSelections.main);
    expect(selectionOf({})?.instanceId).toBe("codex");
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("AI later survives a restart and only an explicit provider choice clears it", async () => {
  const before = readSettings();
  const data = join(mkdtempSync(join(tmpdir(), "life-later-")), "data");
  try {
    setSettings({ agentService: null, engine: null, aiDeferred: null });
    await init(
      { name: "Sample Owner", email: [], phone: [] },
      data,
      undefined,
      deferInitialAI
    );
    const initial = initialChangesOf("later", readSettings(), "English", false);
    expect(
      initial
        .map(({ key }) => key)
        .filter((key) =>
          [
            "engine",
            "agentService",
            "messaging.agentReplies",
            "budget",
          ].includes(key)
        )
    ).toEqual([]);
    await changeSetting(initial, "defer", "setup", { by: "tap" });
    const saved = readSettings(SETTINGS);
    expect(saved.aiDeferred).toBe(true);
    expect(saved.agentService).toBeUndefined();
    expect(saved.engine).toBeUndefined();
    expect(saved.host?.neverSleep).toBe(false);
    await expect(
      changeSetting(
        [{ key: "engine", value: "claude" }],
        "typed choice",
        "typed"
      )
    ).rejects.toThrow("Are you sure?");
    await changeSetting([{ key: "engine", value: null }], "reset", "setup", {
      by: "tap",
    });
    expect(readSettings(SETTINGS).aiDeferred).toBe(true);
    await changeSetting(
      engineChangesOf("codex", saved),
      "setup AI",
      "setup",
      { by: "tap" },
      "codex"
    );
    expect(readSettings(SETTINGS).aiDeferred).toBeUndefined();
    expect(readSettings(SETTINGS).engine).toBe("codex");
    expect(readSettings(SETTINGS).agentService).toEqual({
      setupProvider: "codex",
    });
    expect(deferInitialAI).toThrow("already configured");
  } finally {
    writeSettings(SETTINGS, before);
  }
}, 20000);
