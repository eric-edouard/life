import { afterEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { DAY } from "../../core/clock";
import * as logs from "../../core/log";
import {
  convertLiveVoicePlugins,
  needsLiveVoiceConversion,
  sweepLiveVoiceBackups,
} from "./convert-live-voice-plugins";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

const OPENAI = "sk-made-up-openai";
const GEMINI = "made-up-gemini";

const put = (dir: string, files: Record<string, unknown>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(
      join(dir, path),
      typeof content === "string" ? content : JSON.stringify(content)
    );
  }
};

const CHATGPT = {
  "plugin-data/chatgpt-live/settings.json": {
    language: "French",
    voice: "cedar",
  },
  "plugin-secrets/chatgpt-live.json": { OPENAI_API_KEY: OPENAI },
  "plugins/chatgpt-live/plugin.json": { id: "chatgpt-live" },
  "plugins/chatgpt-live/server.ts": "// code",
};
const GEMINI_LIVE = {
  "plugin-data/gemini-live/settings.json": {
    language: "Klingon",
    softTicks: false,
    speed: "Faster",
    voice: "aoede",
  },
  "plugin-secrets/gemini-live.json": { GEMINI_API_KEY: GEMINI },
  "plugins/gemini-live/plugin.json": { id: "gemini-live" },
};
/** ChatGPT on, Gemini waiting for his answer, and a third plugin that has nothing to do with it. */
const BOTH = {
  ...CHATGPT,
  ...GEMINI_LIVE,
  "plugin-secrets/money.json": { MONEY_KEY: "m" },
  "plugins/money/plugin.json": { id: "money" },
  "plugins/state.json": {
    disabled: ["gemini-live"],
    installs: { "chatgpt-live": "a", "gemini-live": "b", money: "c" },
    pendingApproval: {
      "gemini-live": {
        installId: "b",
        requestedAt: "2026-12-30T07:00:00Z",
        requestId: "dec_made_up",
      },
    },
  },
  "settings.json": { preferences: { minInterruptImpact: "asked" } },
};
const CONVERTED = {
  gemini: { softTicks: false, speed: "Faster", voice: "aoede" },
  openai: { language: "French", voice: "cedar" },
  provider: "openai",
};

const stateOf = (files: Record<string, unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-move-"));
  dirs.push(dir);
  put(dir, files);
  const read = (path: string): unknown =>
    JSON.parse(readFileSync(join(dir, path), "utf8"));
  const withdrawn: string[] = [];
  return {
    convert: (after?: (step: string) => void, now = () => 1000) => {
      convertLiveVoicePlugins(dir, {
        ...(after === undefined ? {} : { after }),
        now,
        withdraw: (ids) => withdrawn.push(...ids),
      });
    },
    dir,
    read,
    withdrawn,
  };
};

const everyFileOf = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [path.slice(dir.length), readFileSync(path, "utf8")];
      })
  );

test("his keys and choices move, the one that is on stays on, the card goes, and only then the two plugins", () => {
  const { convert, dir, read, withdrawn } = stateOf(BOTH);
  expect(needsLiveVoiceConversion(dir)).toBe(true);
  convert();
  expect(read("live-voice-keys.json")).toEqual({
    gemini: GEMINI,
    openai: OPENAI,
  });
  // A language the plugin itself refused is no choice of his.
  expect(read("settings.json")).toMatchObject({
    liveVoice: CONVERTED,
    preferences: { minInterruptImpact: "asked" },
  });
  expect(withdrawn).toEqual(["dec_made_up"]);
  expect(readdirSync(join(dir, "plugins")).toSorted()).toEqual([
    "money",
    "state.json",
  ]);
  expect(read("plugins/state.json")).toEqual({
    disabled: [],
    installs: { money: "c" },
  });
  expect(readdirSync(join(dir, "plugin-secrets"))).toEqual(["money.json"]);
  expect(readdirSync(join(dir, "plugin-data"))).toEqual([]);

  // The copy holds what was there, byte for byte.
  const backup = join("migrations-backup", "live-voice-plugins-1000");
  for (const [path, content] of Object.entries({
    ...CHATGPT,
    ...GEMINI_LIVE,
    "plugins/state.json": BOTH["plugins/state.json"],
  })) {
    expect(readFileSync(join(dir, backup, path), "utf8")).toBe(
      typeof content === "string" ? content : JSON.stringify(content)
    );
  }

  const after = everyFileOf(dir);
  expect(needsLiveVoiceConversion(dir)).toBe(false);
  convert(undefined, () => 2000);
  expect(everyFileOf(dir)).toEqual(after);
});

test("stopped after any step, the next start goes on to the same end", () => {
  for (const step of ["backup", "keys", "settings", "withdrawn"]) {
    const { convert, dir, read } = stateOf(BOTH);
    expect(() => {
      convert((now) => {
        if (now === step) throw new Error("stopped");
      });
    }).toThrow("stopped");
    // Nothing of his is gone before all of it is written.
    expect(existsSync(join(dir, "plugins/chatgpt-live/server.ts"))).toBe(true);
    convert(undefined, () => 2000);
    expect(read("live-voice-keys.json")).toEqual({
      gemini: GEMINI,
      openai: OPENAI,
    });
    expect(read("settings.json")).toMatchObject({ liveVoice: CONVERTED });
    expect(needsLiveVoiceConversion(dir)).toBe(false);
  }
  // Stopped with their folders gone and the rest still there: both read as off until the next start ends it.
  const halfway = stateOf(BOTH);
  expect(() => {
    halfway.convert((now) => {
      if (now === "folders") throw new Error("stopped");
    });
  }).toThrow("stopped");
  expect(halfway.read("plugins/state.json")).toMatchObject({
    disabled: ["chatgpt-live", "gemini-live"],
  });
  halfway.convert(undefined, () => 2000);
  expect(halfway.read("settings.json")).toMatchObject({ liveVoice: CONVERTED });
  expect(halfway.read("plugins/state.json")).toEqual({
    disabled: [],
    installs: { money: "c" },
  });
  expect(needsLiveVoiceConversion(halfway.dir)).toBe(false);
  // Stopped between the two removals.
  const { convert, dir, read } = stateOf(BOTH);
  convert();
  put(dir, GEMINI_LIVE);
  convert(undefined, () => 2000);
  expect(read("settings.json")).toMatchObject({ liveVoice: CONVERTED });
  expect(needsLiveVoiceConversion(dir)).toBe(false);
});

test("a file that can't be read changes nothing, and is named without its words", () => {
  for (const [path, text] of [
    ["plugin-secrets/chatgpt-live.json", `{"OPENAI_API_KEY": ${OPENAI}`],
    ["plugin-data/gemini-live/settings.json", "[1]"],
    ["plugins/state.json", "{"],
    ["live-voice-keys.json", `{"openai": ${OPENAI}`],
    ["settings.json", "{"],
  ] as const) {
    const { convert, dir } = stateOf({ ...BOTH, [path]: text });
    const before = everyFileOf(dir);
    let message = "";
    try {
      convert();
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(OPENAI);
    expect(everyFileOf(dir)).toEqual(before);
  }
});

test("a key and a choice Life already holds win over the plugin's", () => {
  const { convert, read } = stateOf({
    ...BOTH,
    "live-voice-keys.json": { openai: "newer" },
    "settings.json": {
      liveVoice: { openai: { voice: "marin" }, provider: "gemini" },
    },
  });
  convert();
  expect(read("live-voice-keys.json")).toEqual({
    gemini: GEMINI,
    openai: "newer",
  });
  expect(read("settings.json")).toMatchObject({
    liveVoice: {
      ...CONVERTED,
      openai: { language: "French", voice: "marin" },
      provider: "gemini",
    },
  });
});

test("one plugin switched off stays off, one with no key moves its choices, none does nothing", () => {
  const off = stateOf({
    ...CHATGPT,
    "plugins/state.json": {
      disabled: ["chatgpt-live"],
      installs: { "chatgpt-live": "a" },
    },
  });
  off.convert();
  expect(off.read("settings.json")).toMatchObject({
    liveVoice: { openai: CONVERTED.openai, provider: "off" },
  });
  expect(off.read("live-voice-keys.json")).toEqual({ openai: OPENAI });

  const { "plugin-secrets/chatgpt-live.json": _key, ...restored } = CHATGPT;
  const keyless = stateOf({
    ...restored,
    "plugins/state.json": { disabled: [], installs: { "chatgpt-live": "a" } },
  });
  keyless.convert();
  expect(keyless.read("settings.json")).toMatchObject({
    liveVoice: { openai: CONVERTED.openai, provider: "openai" },
  });
  expect(existsSync(join(keyless.dir, "live-voice-keys.json"))).toBe(false);

  const none = stateOf({ "settings.json": {} });
  expect(needsLiveVoiceConversion(none.dir)).toBe(false);
  none.convert();
  expect(readdirSync(none.dir)).toEqual(["settings.json"]);
});

test("no log line holds a key, and the copy goes after 30 days, nothing else with it", () => {
  const lines = spyOn(logs, "log");
  const { convert, dir } = stateOf(BOTH);
  convert();
  const logged = JSON.stringify(lines.mock.calls);
  lines.mockRestore();
  expect(logged).toContain("live-voice.plugins-converted");
  expect(logged).not.toContain(OPENAI);
  expect(logged).not.toContain(GEMINI);

  mkdirSync(join(dir, "migrations-backup", "another"));
  sweepLiveVoiceBackups(dir, 29 * DAY);
  expect(readdirSync(join(dir, "migrations-backup"))).toHaveLength(2);
  sweepLiveVoiceBackups(dir, 31 * DAY);
  expect(readdirSync(join(dir, "migrations-backup"))).toEqual(["another"]);
});
