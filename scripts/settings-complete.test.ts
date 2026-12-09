import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  controlOf,
  SETTING_DEFINITIONS,
  storedSchemaAt,
  VOICE_VALUES,
} from "@life/server/src/core/setting-definitions";
import { Settings } from "@life/server/src/core/settings";
import { Glob } from "bun";
import { z } from "zod";

// Settings stay complete as the app changes (the owner, 9 Dec 2026): every value he could configure is a setting
// definition, so it reaches the screen, Ask Life and `bun life settings` at once, or is named below with why not.
// Adding, renaming or removing a configurable fails here until its definition is added, moved or deleted.

/** Stored values that are not settings, each with its reason. */
const NOT_SETTINGS: Record<string, string> = {
  "backup.password":
    "a secret: set by backup's Mac step (`bun life backup start`)",
  "backup.repository":
    "set with the backup's key by its Mac step; `backup` turns it off",
  "desk.agentPostRepos":
    "the send guard's: its own writer, never Ask Life (B2)",
  lifeChat: "legacy: the retired bot's chat key, read only, never a want",
};

/** The voice server's switches that are no setting of their own, each with its reason. */
const NOT_VOICE_SETTINGS: Record<string, string> = {
  engine: "follows Life's `engine` (the gate writes it there)",
  transcriber: "written by the gate from `voice.transcriber`, his pin",
};

/** `LIFE_*` variables the server reads: never his configurables (an env-only one is refused), each with its reason. */
const NOT_SETTING_ENV: Record<string, string> = {
  LIFE_BRIDGES_DIR: "a path override for a checkout or a test",
  LIFE_CODE_DIR: "where Life's own code is: the app sets it",
  LIFE_DESK_AGENT: "marks a desk agent's process (the CLI's refusal)",
  LIFE_DRIVER_PID: "the supervising process, internal",
  LIFE_EVENTKIT: "a process override for the EventKit tool",
  LIFE_LLAMA_SERVER: "a developer's local model server",
  LIFE_LLM: "a developer's model override for benches",
  LIFE_MACHINE_DIR: "a path override for a checkout or a test",
  LIFE_NOW: "the clock, for tests and replays",
  LIFE_OWNER_DATA_DIR: "a path override for a checkout or a copy",
  LIFE_PORT: "a process override for a second server",
  LIFE_REPLAY_CLOCK: "the replay's clock",
  LIFE_STATE_DIR: "a path override for a checkout or a test",
  LIFE_UPDATE_FEED: "Life's own release infrastructure",
  LIFE_UPDATE_FEED_URL: "Life's own release infrastructure",
  LIFE_VERSION: "the build's stamp",
};

/** Settings that change a host named in SECURITY.md "What leaves the Mac", or a path Life runs: each must be `leaves`. */
const MUST_LEAVE = [
  "appointmentsCalendar",
  "backfillEngine",
  "connector.origin",
  "desk.agentsRepo",
  "desk.claudeApp",
  "desk.claudeLogin",
  "desk.defaultRuntime",
  "desk.roleRuntimes",
  "desk.runtimes",
  "desk.t3Seat",
  "desk.webSearch",
  "dictationHeard",
  "engine",
  "githubRepos",
  "mail",
  "mail.from",
  "mail.to",
  "pastCalendar",
  "reposFolder",
  "sources",
  "todoList",
  "transcription",
  "voice.ai",
  "voice.transcriber",
  "voice.url",
];

/** A safety value or a secret: never a setting. */
const SAFETY = /agentPostRepos|sendGuard|password|secret|token|apiKey/i;

const unwrap = (t: z.ZodType): z.ZodType =>
  t instanceof z.ZodOptional ||
  t instanceof z.ZodDefault ||
  t instanceof z.ZodNullable
    ? unwrap(t.unwrap() as z.ZodType)
    : t;

/** Every stored leaf's path: an object's fields, a union's object's fields beside the union itself. */
function leavesOf(t: z.ZodType, path: string): string[] {
  const bare = unwrap(t);
  if (bare instanceof z.ZodObject) {
    return Object.entries(bare.shape).flatMap(([k, v]) =>
      leavesOf(v as z.ZodType, path ? `${path}.${k}` : k)
    );
  }
  if (
    bare instanceof z.ZodUnion &&
    !(bare instanceof z.ZodDiscriminatedUnion)
  ) {
    return [
      path,
      ...(bare.options as z.ZodType[]).flatMap((o) =>
        unwrap(o) instanceof z.ZodObject ? leavesOf(o, path) : []
      ),
    ];
  }
  return [path];
}

const KEYS = new Set(SETTING_DEFINITIONS.map((d) => d.key));
/** A leaf is covered by its own definition, or by one above it that holds the whole part (drawn as its own page). */
const isCovered = (leaf: string) =>
  KEYS.has(leaf) ||
  SETTING_DEFINITIONS.some(
    (d) => !d.kept && d.store === "settings" && leaf.startsWith(`${d.key}.`)
  );

test("settings-complete: every stored setting is a definition or on NOT_SETTINGS with its reason", () => {
  const missing = leavesOf(Settings, "").filter(
    (leaf) => !(isCovered(leaf) || leaf in NOT_SETTINGS)
  );
  expect(missing).toEqual([]);
  // NOT_SETTINGS names only what exists, and nothing that is a setting.
  for (const key of Object.keys(NOT_SETTINGS)) {
    expect([key, storedSchemaAt(key) !== undefined, KEYS.has(key)]).toEqual([
      key,
      true,
      false,
    ]);
  }
});

test("settings-complete: every definition names a stored key, its words, its section and its info", () => {
  for (const d of SETTING_DEFINITIONS) {
    const ok =
      (d.store === "ledger" ||
        (d.store === "voice" ? VOICE_VALUES[d.key] : storedSchemaAt(d.key)) !==
          undefined) &&
      d.label.length > 0 &&
      [d.info.title, d.info.what, d.info.effect, d.info.default].every(
        (w) => w.length > 0
      );
    expect([d.key, ok]).toEqual([d.key, true]);
  }
  expect(KEYS.size).toBe(SETTING_DEFINITIONS.length);
});

test('settings-complete: a list is summed up by its count, so each list has its unit\'s word ("11 sources")', () => {
  const unitless = SETTING_DEFINITIONS.filter(
    (d) => ["list", "multi"].includes(controlOf(d).kind) && !d.unit
  ).map((d) => d.key);
  expect(unitless).toEqual([]);
});

test("settings-complete: a pick of several shows each option by its label, never its id", () => {
  const unlabelled = SETTING_DEFINITIONS.flatMap((d) => {
    const control = controlOf(d);
    return control.kind === "multi"
      ? control.options
          .filter((o) => !d.choices?.some((c) => c.value === o))
          .map((o) => `${d.key}: ${o}`)
      : [];
  });
  expect(unlabelled).toEqual([]);
});

test("settings-leaves: what widens what leaves the Mac, or names a path Life runs, is `leaves`; no safety value or secret is a setting", () => {
  for (const key of MUST_LEAVE) {
    expect([
      key,
      KEYS.has(key) ? settingRulesOf(key) : "not a setting",
    ]).toEqual([key, true]);
  }
  expect([...KEYS].filter((k) => SAFETY.test(k))).toEqual([]);
});

const settingRulesOf = (key: string) =>
  SETTING_DEFINITIONS.find((d) => d.key === key)?.rules.includes("leaves");

test("settings-complete: the server reads no `LIFE_*` variable that is his configurable", () => {
  const read = new Set<string>();
  const dir = join(import.meta.dir, "../apps/server/src");
  for (const file of new Glob("**/*.ts").scanSync(dir)) {
    if (file.endsWith(".test.ts") || file.startsWith("test-")) {
      continue;
    }
    for (const [, name] of readFileSync(join(dir, file), "utf8").matchAll(
      /\benv\.(LIFE_\w+)/g
    )) {
      read.add(name as string);
    }
  }
  expect([...read].filter((n) => !(n in NOT_SETTING_ENV)).toSorted()).toEqual(
    []
  );
});

test("settings-complete: every voice server switch and its vocabulary is a definition that takes what voice takes", () => {
  const api = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../apps/voice/apps/server/openapi.json"),
      "utf8"
    )
  ).components.schemas;
  const switches = Object.entries(
    api.Switches.properties as Record<string, { enum?: string[] }>
  );
  const voiceKeys = SETTING_DEFINITIONS.filter((d) => d.store === "voice").map(
    (d) => d.key
  );
  const keyOf = (name: string) =>
    voiceKeys.find((k) => k.split(".").at(-1) === name);
  expect(
    switches
      .filter(([name]) => !(keyOf(name) || name in NOT_VOICE_SETTINGS))
      .map(([name]) => name)
  ).toEqual([]);
  // Each takes voice's own values: its enum whole.
  for (const [name, prop] of switches) {
    const key = keyOf(name);
    if (key && prop.enum) {
      expect([
        key,
        prop.enum.every((v) => VOICE_VALUES[key]?.safeParse(v).success),
      ]).toEqual([key, true]);
    }
  }
  expect(api.Vocabulary.properties.terms.maxItems).toBe(100);
  expect(voiceKeys).toContain("vocabulary");
});
