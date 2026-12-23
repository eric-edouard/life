import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { setSettings } from "../../core/settings";
import type { ScreenLook } from "../../sources/screen/screen-words";
import { hostPlatform } from "../platform/host-platform";
import { screenWords } from "./remember-screen";

// `life-screen words` played by a script: what starts it, what stops it, what is kept and what the status says.

const dir = mkdtempSync(join(tmpdir(), "screen-words-helper-"));
const starts = join(dir, "starts");
const helper = (body: string) => {
  const file = join(dir, "helper.js");
  writeFileSync(
    file,
    `require("node:fs").appendFileSync(${JSON.stringify(starts)}, process.argv.slice(2).join(",") + "\\n");
     const say = (x) => process.stdout.write(JSON.stringify(x) + "\\n");
     const look = (line) => say({ app: "com.example.reader", appName: "Reader", lines: [line], title: "Quay" });
     ${body}`
  );
  return () => [process.execPath, file];
};
const started = () => {
  try {
    return readFileSync(starts, "utf8").trim().split("\n");
  } catch {
    return [];
  }
};
const statusOf = () =>
  readJson<{ isOff?: boolean; lastError?: string }>(
    join(LIFE_STATE_DIR, "jobs", "screen-words.json")
  );
const LEAVES = `process.stdin.on("end", () => process.exit(0)).resume();`;

afterEach(() => {
  rmSync(starts, { force: true });
  setSettings({ screen: null });
});

/** Runs the loop while `during` looks on, then stops it. */
const running = async (
  options: Parameters<typeof screenWords>[0],
  during: (kept: ScreenLook[]) => Promise<void>
) => {
  const stop = new AbortController();
  const kept: ScreenLook[] = [];
  const run = screenWords({
    keep: (look) => kept.push(look),
    ...options,
  }).run(stop.signal);
  try {
    await during(kept);
  } finally {
    stop.abort();
    await run;
  }
};
const until = async (isTrue: () => boolean) => {
  for (let i = 0; i < 400 && !isTrue(); i += 1) {
    await Bun.sleep(25);
  }
  expect(isTrue()).toBe(true);
};

test("screen-words-off: off by default, no helper starts, and the job says it is off", async () => {
  const words = screenWords({ command: helper(LEAVES) });
  await words.tick();
  setSettings({ screen: { remembersWords: false } });
  await words.tick();
  expect(started()).toEqual([]);
  expect(statusOf()?.isOff).toBe(true);
});

test("screen-words-on: his setting starts it with the apps left out, and what it reads is kept", async () => {
  setSettings({ screen: { excludedApps: ["Diary"], remembersWords: true } });
  expect(hostPlatform.readsScreenWords).toBe(process.platform === "darwin");
  await running(
    {
      command: helper(
        `say({ state: "watching" }); look("Ferry at dawn"); ${LEAVES}`
      ),
      isOn: () => true,
    },
    async (kept) => {
      await until(() => kept.length === 1);
      expect(kept[0]?.lines).toEqual(["Ferry at dawn"]);
      expect(started()).toHaveLength(1);
      expect(started()[0]).toStartWith("app.life,");
      expect(started()[0]).toEndWith(",Diary");
    }
  );
});

test("screen-words-off-at-once: turned off, the helper leaves and nothing it still says is kept", async () => {
  let isOn = true;
  await running(
    {
      // It goes on saying things, after its input ended too: only the kill ends it.
      command: helper(`setInterval(() => look("Ferry"), 20);`),
      isOn: () => isOn,
    },
    async (kept) => {
      await until(() => kept.length > 0);
      isOn = false;
      const before = kept.length;
      await Bun.sleep(200);
      expect(kept.length).toBe(before);
    }
  );
  expect(started()).toHaveLength(1);
}, 15_000);

test("screen-words-left-out-changed: a new app left out starts the helper again with it", async () => {
  let his = ["Diary"];
  await running(
    { command: helper(LEAVES), excluded: () => his, isOn: () => true },
    async () => {
      await until(() => started().length === 1);
      his = ["Diary", "Bank"];
      await until(() => started().length === 2);
      expect(started()[1]).toEndWith(",Diary,Bank");
    }
  );
}, 15_000);

test("screen-words-not-allowed: a missing permission is said in the status in plain words, and it is not asked again at once", async () => {
  await running(
    {
      command: helper(`say({ state: "not-allowed" });`),
      isOn: () => true,
    },
    async () => {
      await until(() => statusOf()?.lastError !== undefined);
      expect(statusOf()?.lastError).toBe(
        "Life can't remember what is on the screen: Screen Recording is off for Life in System Settings"
      );
      await Bun.sleep(1500);
      expect(started()).toHaveLength(1);
    }
  );
}, 15_000);
