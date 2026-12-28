import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { z } from "zod";

import { LIFE_CODE_DIR } from "../../core/paths";
import { readSettings } from "../../core/settings";
import { convertDailyTodoLimit } from "../../memory/matters/convert-daily-todo-limit";
import { OwnerInstruction } from "../../memory/matters/instructions";
import { LedgerEntry } from "../../records/ledger-entry";
import { migrateStagedRestore, runStartupAdmission } from "./startup-admission";

// Regression cases retired-numbers: the eight pacing numbers leave settings.json at Life's start; the daily limit on
// automatic to-dos becomes his words first. Made-up settings only.

const Frozen = z.object({
  settings: z.object({
    withOptionalFields: z.looseObject({
      agentService: z.record(z.string(), z.unknown()),
      mail: z.object({ from: z.string(), to: z.string() }),
      payments: z.record(z.string(), z.unknown()),
      phone: z.record(z.string(), z.unknown()),
      preferences: z.record(z.string(), z.unknown()),
    }),
  }),
});
const FROZEN = Frozen.parse(
  JSON.parse(
    readFileSync(
      join(LIFE_CODE_DIR, "fixtures/migrations/v0.14/records.json"),
      "utf-8"
    )
  )
);
const KEPT = { cardDeadlineMarginHours: 4 };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const linesOf = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as unknown)
    : [];

/** A made-up Life with this whole settings file, its data a repo of its own. */
const lifeOf = (whole: object, files: Record<string, object[]> = {}) => {
  const root = mkdtempSync(join(tmpdir(), "life-numbers-"));
  roots.push(root);
  const stateDir = join(root, "state");
  const dataDir = join(root, "data");
  const memory = join(dataDir, "memory");
  mkdirSync(stateDir);
  mkdirSync(memory, { recursive: true });
  const settings = join(stateDir, "settings.json");
  writeFileSync(settings, JSON.stringify(whole));
  for (const [name, lines] of Object.entries(files)) {
    writeFileSync(
      name === "owner-changes.jsonl"
        ? join(stateDir, name)
        : join(memory, name),
      lines.map((l) => `${JSON.stringify(l)}\n`).join("")
    );
  }
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dataDir }).stdout.toString();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", ".");
  git("commit", "-q", "--allow-empty", "-m", "seed");
  return {
    admit: () => runStartupAdmission({ dataDir, stateDir, version: "0.15.0" }),
    backups: () =>
      readdirSync(stateDir)
        .filter((f) => f.startsWith("settings.json.before-"))
        .map((f): unknown =>
          JSON.parse(readFileSync(join(stateDir, f), "utf-8"))
        ),
    commits: () => git("log", "--format=%s").trim().split("\n").length - 1,
    dataDir,
    git,
    instructions: () =>
      linesOf(join(memory, "instructions.jsonl")).map((l) =>
        OwnerInstruction.parse(l)
      ),
    isClean: () => git("status", "--porcelain").trim() === "",
    ledger: () =>
      linesOf(join(memory, "ledger.jsonl")).map((l) => LedgerEntry.parse(l)),
    preferences: () => readSettings(settings).preferences,
    settings,
    stateDir,
  };
};

/** One whose settings hold `preferences` alone. */
const lifeWith = (preferences: object, files: Record<string, object[]> = {}) =>
  lifeOf({ preferences }, files);

const change = (what: string, from: string, allowedBy: string) => ({
  act: "setting",
  allowedBy,
  at: "2026-12-20T09:00:00.000Z",
  from,
  ref: "preferences.autoAddDaily",
  schemaVersion: 1,
  what,
});
const autoAdd = (on: boolean) => ({
  after: { on },
  at: "2026-12-01T09:00:00.000Z",
  id: "entry_000000000001",
  kind: "auto_add",
  result: "ok",
  schemaVersion: 1,
  target: "auto_add",
  via: "session",
  why: "the owner's words",
});

test("none changed: nothing is written, not even a backup", async () => {
  const life = lifeWith(KEPT);
  expect((await life.admit()).settingsMigrated).toBe(false);
  expect(life.preferences()).toEqual(KEPT);
  expect([life.backups(), life.instructions(), life.commits()]).toEqual([
    [],
    [],
    0,
  ]);
});

test("one changed: a number with no meaning left goes, kept in the backup alone; the old default says nothing", async () => {
  const life = lifeWith({ askWithinDays: 7, autoAddDaily: 3 });
  expect((await life.admit()).settingsMigrated).toBe(true);
  expect(life.preferences()).toBeUndefined();
  expect(life.backups()).toEqual([
    { preferences: { askWithinDays: 7, autoAddDaily: 3 } },
  ]);
  expect(life.instructions()).toEqual([]);
});

test("all eight changed: only the daily limit becomes a line, marked as Life's; a second start changes nothing", async () => {
  const { preferences } = FROZEN.settings.withOptionalFields;
  const life = lifeWith(preferences);
  await life.admit();
  expect(Object.keys(life.preferences() ?? {}).toSorted()).toEqual([
    "calendarReminderMinutes",
    "callsPastSpendingStop",
    "cardDeadlineMarginHours",
    "importantWorkStopTimes",
    "minInterruptImpact",
    "pastMonthWakeDelayMinutes",
    "workSpendingStopPercent",
  ]);
  expect(life.backups()).toEqual([{ preferences }]);
  const [line, ...rest] = life.instructions();
  expect(rest).toEqual([]);
  expect(line).toMatchObject({ said: line?.text, via: "converted" });
  expect(line?.text).toContain("at most 5 to-dos a day");
  expect([life.commits(), life.isClean()]).toEqual([1, true]);
  const again = await life.admit();
  expect(again.settingsMigrated).toBe(false);
  expect(life.instructions()).toHaveLength(1);
  expect([life.backups().length, life.commits()]).toEqual([1, 1]);
});

test("`said` is his recorded words for the value it has now, never a tap's nor an older value's", async () => {
  const saidOf = async (...changes: object[]) => {
    const life = lifeWith(
      { autoAddDaily: 5 },
      { "owner-changes.jsonl": changes }
    );
    await life.admit();
    const [line] = life.instructions();
    return line?.via === "converted" ? "Life's" : line?.said;
  };
  const five = "preferences.autoAddDaily set to 5 (was 3)";
  const words = "no more than five to-dos a day";
  expect(await saidOf(change(five, "typed", words))).toBe(words);
  expect(await saidOf(change(five, "tap", "his tap in his app"))).toBe(
    "Life's"
  );
  expect(
    await saidOf(
      change(five, "spoken", words),
      change("preferences.autoAddDaily set to 9 (was 5)", "tap", "tap")
    )
  ).toBe("Life's");
});

test("0 turns automatic to-dos off, once, and only where they were on", async () => {
  const on = lifeWith({ autoAddDaily: 0 }, { "ledger.jsonl": [autoAdd(true)] });
  await on.admit();
  expect(on.ledger().map((l) => l.after.on)).toEqual([true, false]);
  expect(on.ledger().at(-1)?.instruction).toBeUndefined();
  expect(on.instructions()).toEqual([]);
  expect(on.isClean()).toBe(true);
  copyFileSync(
    join(
      on.stateDir,
      readdirSync(on.stateDir).find((f) => f.includes(".before-")) ?? ""
    ),
    on.settings
  );
  await on.admit();
  expect(on.ledger()).toHaveLength(2);
  const off = lifeWith({ autoAddDaily: 0 });
  await off.admit();
  expect([off.ledger(), off.preferences()]).toEqual([[], undefined]);
});

test("a commit that fails never stops the start: the line is kept once and the number goes", async () => {
  const breaks: ((life: ReturnType<typeof lifeWith>) => void)[] = [
    (life) => {
      life.git("remote", "add", "origin", "/nowhere");
    },
    (life) => {
      writeFileSync(join(life.dataDir, ".git", "index.lock"), "");
    },
    (life) => {
      rmSync(join(life.dataDir, ".git"), { force: true, recursive: true });
    },
  ];
  for (const broken of breaks) {
    const life = lifeWith({ autoAddDaily: 8 });
    broken(life);
    await life.admit();
    expect(life.instructions()).toHaveLength(1);
    expect(life.preferences()).toBeUndefined();
    expect(life.backups()).toEqual([{ preferences: { autoAddDaily: 8 } }]);
    await life.admit();
    expect(life.instructions()).toHaveLength(1);
  }
});

test("an append cut anywhere is written again whole, his other lines kept", async () => {
  for (const [daily, name] of [
    [8, "instructions.jsonl"],
    [0, "ledger.jsonl"],
  ] as const) {
    const files = { "ledger.jsonl": [autoAdd(true)] };
    const whole = lifeWith({ autoAddDaily: daily }, files);
    await whole.admit();
    const text = readFileSync(join(whole.dataDir, "memory", name), "utf-8");
    const before = daily === 0 ? `${JSON.stringify(autoAdd(true))}\n` : "";
    const line = text.slice(before.length);
    const afterId = line.indexOf(`"id":"`) + 30;
    // The last: whole but for its newline, which every reader skips and the next append sets aside.
    for (const cut of [1, 20, afterId, line.length - 2, line.length - 1]) {
      const life = lifeWith({ autoAddDaily: daily }, files);
      writeFileSync(
        join(life.dataDir, "memory", name),
        before + line.slice(0, cut)
      );
      await life.admit();
      expect(
        daily === 0
          ? life.ledger().map((l) => l.after.on)
          : life.instructions().map((l) => l.text)
      ).toEqual(
        daily === 0 ? [true, false] : whole.instructions().map((l) => l.text)
      );
      expect(life.preferences()).toBeUndefined();
    }
  }
});

test("stopped before the settings drop it: the next start finishes, with one line", async () => {
  const later = lifeWith({ autoAddDaily: 8 });
  await convertDailyTodoLimit({
    commit: true,
    daily: 8,
    dataDir: later.dataDir,
  });
  await later.admit();
  expect([later.instructions().length, later.commits()]).toEqual([1, 1]);
  expect(later.preferences()).toBeUndefined();
});

test("from a backup: a staged restore converts the same and commits nothing", async () => {
  const life = lifeWith({ autoAddDaily: 8, wakeSettleSeconds: 5 });
  await migrateStagedRestore({
    dataDir: life.dataDir,
    stateDir: life.stateDir,
  });
  expect(life.instructions()).toHaveLength(1);
  expect(life.preferences()).toBeUndefined();
  expect(life.commits()).toBe(0);
});

test("no memory yet: no folder is started where setup will move one in", async () => {
  const life = lifeWith({ autoAddDaily: 8 });
  rmSync(life.dataDir, { force: true, recursive: true });
  await life.admit();
  expect(existsSync(life.dataDir)).toBe(false);
  expect(life.preferences()).toBeUndefined();
});

// Regression cases everything-is-gone: the "Everything" interruption level (`low`) becomes "Life decides".

test("everything-is-gone: a stored Everything becomes Life decides once, its backup kept, the other levels untouched", async () => {
  const life = lifeWith({ ...KEPT, minInterruptImpact: "low" });
  // No reader knows the old value: without the conversion the settings don't read at all.
  expect(() => life.preferences()).toThrow();
  expect((await life.admit()).settingsMigrated).toBe(true);
  const now = { ...KEPT, minInterruptImpact: "medium" } as const;
  expect(life.preferences()).toEqual(now);
  expect(life.backups()).toEqual([
    { preferences: { ...KEPT, minInterruptImpact: "low" } },
  ]);
  expect((await life.admit()).settingsMigrated).toBe(false);
  expect(life.backups()).toHaveLength(1);
  expect([life.commits(), life.instructions()]).toEqual([0, []]);
  for (const level of ["asked", "high", "medium"]) {
    const other = lifeWith({ minInterruptImpact: level });
    expect((await other.admit()).settingsMigrated).toBe(false);
    expect(other.backups()).toEqual([]);
  }
});

test("everything-is-gone: it goes with his old numbers in one write, from a restored backup, and with no working repo", async () => {
  const both = { autoAddDaily: 8, minInterruptImpact: "low" };
  const kept = { minInterruptImpact: "medium" } as const;
  const together = lifeWith(both);
  await together.admit();
  expect(together.preferences()).toEqual(kept);
  expect(together.instructions()).toHaveLength(1);
  const restored = lifeWith(both);
  await migrateStagedRestore({
    dataDir: restored.dataDir,
    stateDir: restored.stateDir,
  });
  expect(restored.preferences()).toEqual(kept);
  const broken = lifeWith(both);
  rmSync(join(broken.dataDir, ".git"), { force: true, recursive: true });
  await broken.admit();
  expect(broken.preferences()).toEqual(kept);
});

test("everything-is-gone: settings cut in half, or bad elsewhere, are never written over", async () => {
  const cut = '{"preferences":{"minInterruptImpact":"low"';
  const bad = '{"preferences":{"minInterruptImpact":"low","made":"up"}}';
  for (const text of [cut, bad]) {
    const life = lifeWith({});
    writeFileSync(life.settings, text);
    await life.admit().catch(() => undefined);
    expect(readFileSync(life.settings, "utf-8")).toBe(text);
    expect(life.backups()).toEqual([]);
  }
});

// Regression cases settings-from-a-public-version: a whole settings file as each public version writes it.

const without = (part: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(part).filter(([k]) => !keys.includes(k)));
/** Every key v0.15.0 and v0.17.0 can write (one schema): the frozen file, which both tags' own code took and wrote. */
const V0_17 = FROZEN.settings.withOptionalFields;
/** v0.14.0's: without the keys that came after it, and with the OpenRouter pins it still took. */
const v014With = (model: string, openrouter: object) => ({
  ...without(
    V0_17,
    "host",
    "memory",
    "memoryTier",
    "search",
    "subscriptionReservePercent"
  ),
  agentService: {
    ...without(
      V0_17.agentService,
      "autoUpdateProviders",
      "backgroundCompaction",
      "keepAwake",
      "promptSuggestions",
      "setupProvider"
    ),
    scopes: {
      "area:work": { allowed: ["pi"], selection: { instanceId: "pi", model } },
    },
  },
  openrouter,
  preferences: V0_17.preferences,
});
const PUBLIC_VERSIONS = [
  {
    kept: v014With("openrouter/deepseek/deepseek-v4-pro", {
      model: "deepseek/deepseek-v4-pro",
      speed: "balanced",
    }),
    version: "v0.14.0",
    written: v014With("openrouter/deepseek/deepseek-v4-pro", {
      model: "deepseek/deepseek-v4-pro",
      speed: "balanced",
    }),
  },
  { kept: V0_17, version: "v0.15.0 and v0.17.0", written: V0_17 },
];
const MAC_AGENTS = "/Users/made-up/agents";
const PC_AGENTS = "C:\\Users\\made up\\agents";
const FOLDERS = {
  "a Mac": { agents: MAC_AGENTS, repos: "~/Work" },
  // A drive's path is absolute to Windows alone: only there does this Life hold one.
  "a Windows PC": {
    agents: isAbsolute(PC_AGENTS) ? PC_AGENTS : MAC_AGENTS,
    repos: "D:\\Work",
  },
};

for (const { kept, version, written } of PUBLIC_VERSIONS) {
  for (const [host, { agents, repos }] of Object.entries(FOLDERS)) {
    test(`settings-from-a-public-version: ${version} on ${host} keeps every choice except the eight numbers, Everything, the dictation engine and the payments selector, once`, async () => {
      const on = (whole: typeof written, preferences: object) => ({
        ...whole,
        agentService: { ...whole.agentService, agentsRepo: agents },
        preferences,
        reposFolder: repos,
      });
      for (const level of ["low", "medium", "high"]) {
        const before = on(written, {
          ...V0_17.preferences,
          minInterruptImpact: level,
        });
        const life = lifeOf(before);
        const text = () => readFileSync(life.settings, "utf-8");
        expect((await life.admit()).settingsMigrated).toBe(true);
        expect(() => readSettings(life.settings)).not.toThrow();
        const after = text();
        expect(JSON.parse(after)).toEqual({
          ...without(
            on(kept, {
              calendarReminderMinutes: 10,
              callsPastSpendingStop: 2,
              cardDeadlineMarginHours: 4,
              importantWorkStopTimes: 2,
              minInterruptImpact: level === "high" ? "high" : "medium",
              pastMonthWakeDelayMinutes: 30,
              workSpendingStopPercent: 20,
            }),
            "mail"
          ),
          // The `{from, to}` mail setting became `pastReportSender` on 28 Dec 2026.
          pastReportSender: V0_17.mail.from,
          payments: without(V0_17.payments, "backend"),
          // Dictation has no engine to choose since 23 Dec 2026.
          phone: without(V0_17.phone, "dictation"),
        });
        const [line] = life.instructions();
        expect(line?.text).toContain("at most 5 to-dos a day");
        expect(life.backups()).toEqual([before]);
        expect((await life.admit()).settingsMigrated).toBe(false);
        expect(text()).toBe(after);
        expect([life.instructions().length, life.backups().length]).toEqual([
          1, 1,
        ]);
      }
    });
  }
}
