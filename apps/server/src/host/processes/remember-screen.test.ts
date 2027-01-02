import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { deleteFromMemory } from "../../memory/delete-from-memory";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { openScreenWords } from "../../memory/search/screen-words-read";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import { withScreenArchive } from "../../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import type { ScreenLook } from "../../sources/screen/screen-words";
import { keepScreenWords } from "../../sources/screen/screen-words";
import { rowsIn, stage } from "../backups/export";
import {
  createComputerScreen,
  isScreenStreamActive,
} from "../remote-control/computer-screen";
import { SCREEN_HINT_FILE, searchFor } from "../search/search-worker";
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
  readJson<{
    isOff?: boolean;
    lastOkAt?: string;
    lastError?: string;
    missingSetup?: string;
  }>(join(LIFE_STATE_DIR, "jobs", "screen-words.json"));
const LEAVES = `process.stdin.on("end", () => process.exit(0)).resume();`;

afterEach(() => {
  rmSync(starts, { force: true });
  rmSync(join(LIFE_STATE_DIR, "jobs", "screen-words.json"), { force: true });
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
  await running(
    {
      command: helper(
        `say({ state: "watching" }); look("Ferry at dawn"); ${LEAVES}`
      ),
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

test.each([
  [
    "not-allowed",
    "Screen Recording is off for Life in System Settings",
    "screen_recording",
  ],
  [
    "no-language",
    "this PC has no text recognition for its language",
    "text_reading",
  ],
  ["stuck", "reading the window in front took too long", undefined],
])(
  "screen-words-trouble: %s is said in the status in plain words, and it is not asked again at once",
  async (state, why, missing) => {
    await running(
      {
        command: helper(`say({ state: ${JSON.stringify(state)} });`),
        isOn: () => true,
      },
      async () => {
        await until(() => statusOf()?.lastError?.includes(why) === true);
        expect(statusOf()?.lastError).toStartWith(
          "Life can't remember what is on the screen: "
        );
        expect(statusOf()?.missingSetup).toBe(missing);
        expect(statusOf()?.lastOkAt).toBeUndefined();
        await Bun.sleep(1500);
        expect(started()).toHaveLength(1);
      }
    );
  },
  15_000
);

test("screen-words-missing-setup: once the helper can watch, its status names nothing missing", async () => {
  await running(
    {
      command: helper(
        `say({ state: "not-allowed" }); setTimeout(() => say({ state: "watching" }), 1500); ${LEAVES}`
      ),
      isOn: () => true,
    },
    async () => {
      await until(() => statusOf()?.missingSetup === "screen_recording");
      await until(() => statusOf()?.missingSetup === undefined);
      expect(statusOf()?.isOff).toBe(false);
      expect(statusOf()?.lastOkAt).toBeDefined();
    }
  );
}, 15_000);

test("screen-words-upgrade: an install from before it is left as it was while off; turned on, it is copied, then gets the table", async () => {
  const store = archiveDb("screen");
  const isScreenFile = (f: string) => f.startsWith("screen");
  const clean = () => {
    for (const f of existsSync(ARCHIVE) ? readdirSync(ARCHIVE) : []) {
      if (isScreenFile(f)) {
        rmSync(join(ARCHIVE, f), { force: true });
      }
    }
  };
  // SQLite's own side files come and go with any reader.
  const files = () =>
    readdirSync(ARCHIVE).filter(
      (f) => isScreenFile(f) && !/-(?:wal|shm)$/.test(f)
    );
  const bytes = () => sha256Hex(readFileSync(store));
  const eventsIn = (path: string) => {
    const db = new Database(path, { readonly: true });
    try {
      return db.query("select rowid, * from events").all();
    } finally {
      db.close();
    }
  };
  const backUp = async () => {
    const dir = mkdtempSync(join(tmpdir(), "screen-words-backup-"));
    try {
      await stage(join(dir, "out"));
      return rowsIn(join(dir, "out", "archive", "screen.sqlite"));
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };
  clean();
  // What the last public version (v0.17.0) leaves: Screen Time's table alone, and settings that name no screen.
  withScreenArchive(ARCHIVE, (a) =>
    a.appendEvents([
      {
        at: "2026-12-20T08:00:00.000Z",
        bundle: "com.example.reader",
        device: "mac",
        domain: "",
        seenAt: "2026-12-20T08:00:05.000Z",
        starting: 1,
        stream: "app",
        visit: "",
      },
    ])
  );
  const before = { bytes: bytes(), events: eventsIn(store) };
  expect(before.events).toHaveLength(1);
  try {
    // Off: its first start, a search, a fetch, a deletion and a backup.
    await screenWords({ command: helper(LEAVES) }).tick();
    const offSearch = await searchFor({
      range: {},
      seesScreen: true,
      words: "ferry",
    });
    expect(offSearch).not.toContain("Seen on the owner's screen");
    expect(offSearch).not.toContain("unavailable");
    expect(offSearch).toContain('"Remember the screen" is not turned on yet');
    expect(openScreenWords("screen-words:1")).toContain("no screen words");
    await expect(
      deleteFromMemory(
        { refs: ["screen-words:1"], said: "that goes" },
        { addOnShownDerivedOf: () => Promise.resolve([]) }
      )
    ).rejects.toThrow("no screen words");
    const matterId = "matter_00000000005c";
    appendMatterEvent({
      at: "2026-12-02T10:00:00.000Z",
      by: "owner",
      goal: "Book the ferry",
      kind: "opened",
      matterId,
      origin: "ask",
      people: [],
      primary: { at: "2026-12-02T09:00:00.000Z", ref: "msg:whatsapp|sw_1" },
      projects: [],
    });
    const ask = { refs: [matterId], said: "that goes" };
    const host = { addOnShownDerivedOf: () => Promise.resolve([]) };
    const preview = await deleteFromMemory(ask, host);
    if (!("confirm" in preview)) {
      throw new Error("expected preview");
    }
    await deleteFromMemory({ ...ask, confirm: preview.confirm }, host);
    expect(await backUp()).toEqual({ events: 1 });
    expect(started()).toEqual([]);
    expect(files()).toEqual(["screen.sqlite"]);
    expect(bytes()).toBe(before.bytes);

    // On: the first words the helper reads.
    setSettings({ screen: { remembersWords: true } });
    let isKept = false;
    await running(
      {
        command: helper(`look("Ferry at dawn"); ${LEAVES}`),
        keep: (look) => {
          isKept = keepScreenWords(look, {
            now: new Date("2026-12-21T09:00:00.000Z"),
          });
        },
      },
      () => until(() => isKept)
    );
    const copy = files().find((f) => f.startsWith("screen-before-words-"));
    expect(files()).toHaveLength(2);
    // The copy has no table: it was made first.
    expect(rowsIn(join(ARCHIVE, copy ?? ""))).toEqual({ events: 1 });
    expect(eventsIn(join(ARCHIVE, copy ?? ""))).toEqual(before.events);
    expect(eventsIn(store)).toEqual(before.events);
    expect(await backUp()).toEqual({ events: 1, screen_words: 1 });
    expect(
      await searchFor({ range: {}, seesScreen: true, words: "ferry" })
    ).toContain("Ferry at dawn");
  } finally {
    clean();
    rmSync(MATTER_LOG, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(SCREEN_HINT_FILE, { force: true });
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(join(LIFE_STATE_DIR, `screen-words-search.sqlite${suffix}`), {
        force: true,
      });
    }
  }
}, 30_000);

test("screen-words-pauses-during-stream: live screen stream pauses OCR and resumes cleanly on close", async () => {
  setSettings({ screen: { remembersWords: true } });
  const streamLockPath = join(dir, "screen-stream.lock");
  const pausedMarker = join(dir, "ocr-paused");
  rmSync(pausedMarker, { force: true });
  const streamHelper = join(dir, "stream-helper.js");
  writeFileSync(
    streamHelper,
    `process.stdin.on("end", () => process.exit(0)).resume();`
  );
  const screen = createComputerScreen({
    command: () => [process.execPath, streamHelper],
    isLocked: () => Promise.resolve(false),
    isOn: () => true,
    isPaired: () => true,
    record: () => undefined,
    streamLockPath,
    supportsPhoneScreen: false,
  });

  await running(
    {
      command: helper(
        `look("Before stream"); process.stdin.on("end", () => { require("node:fs").writeFileSync(${JSON.stringify(pausedMarker)}, "1"); process.exit(0); }).resume();`
      ),
      isPaused: () => isScreenStreamActive(streamLockPath),
    },
    async (kept) => {
      await until(() => kept.length >= 1);
      expect(started()).toHaveLength(1);

      const view = screen.open({ clientId: "phone-1" });
      await until(() => isScreenStreamActive(streamLockPath));
      // Wait for screenWords's next tick to observe the active stream and stop the OCR helper.
      await until(() => existsSync(pausedMarker));
      expect(started()).toHaveLength(1);

      view.close("closed");
      await view.gone;
      expect(isScreenStreamActive(streamLockPath)).toBe(false);

      // Once the stream ends, OCR resumes cleanly on the next tick without waiting RESTART_MS.
      await until(() => started().length >= 2 && kept.length >= 2);
      expect(statusOf()?.lastError).toBeUndefined();
    }
  );
}, 15_000);
