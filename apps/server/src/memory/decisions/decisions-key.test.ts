import { expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { realTime } from "../../core/clock";
import { writeJson } from "../../core/files";
import { changeSetting, setSettings } from "../../core/settings";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as voices from "../../sources/voice-server/voice-server-speakers";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as lock from "../memory-lock";
import { projectSituationPath } from "../situation-parts";
import { decisionsAndKeyNow } from "./decisions";

// The checks' key versions the connector's reads: the same files, the same key; while a run holds the lock the list is
// read again every 5 s (a unit may change a card under the same files' stamp), readers sharing it meanwhile, so its key
// is never given to two reads.

test("the checks' key holds while nothing changed, and while a run holds the lock, a new key every 5 s or on a change", async () => {
  const path = projectSituationPath("test-locked-project");
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const locked = spyOn(lock, "isLocked").mockReturnValue(false);
  try {
    const { key } = await decisionsAndKeyNow(null);
    expect((await decisionsAndKeyNow(null)).key).toBe(key);
    locked.mockReturnValue(true);
    const first = (await decisionsAndKeyNow(null)).key;
    expect(first).not.toBe(key);
    expect((await decisionsAndKeyNow(null)).key).toBe(first);
    setSystemTime(new Date(realTime() + 5000));
    const second = (await decisionsAndKeyNow(null)).key;
    expect(second).not.toBe(first);
    // A file read changed within the 5 s: read again at once, never the shared list (a new card answers).
    writeJson(path, { lines: [] });
    expect((await decisionsAndKeyNow(null)).key).not.toBe(second);
  } finally {
    queue.mockRestore();
    locked.mockRestore();
    setSystemTime();
    rmSync(path, { force: true });
  }
});

// A project head's answer (`read_matters` of a project) is kept under this key: its situation is a file of its own, so
// one written, or rebuilt, gives a new key and an `ifNot` read never answers `unchanged` with the old one.
test("the checks' key moves when a project's situation is written", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const locked = spyOn(lock, "isLocked").mockReturnValue(false);
  const path = projectSituationPath("test-key-project");
  try {
    const { key } = await decisionsAndKeyNow(null);
    writeJson(path, { lines: [] });
    const written = (await decisionsAndKeyNow(null)).key;
    expect(written).not.toBe(key);
    writeJson(path, { lines: [{ cites: ["obs_a"], text: "Moved on." }] });
    expect((await decisionsAndKeyNow(null)).key).not.toBe(written);
  } finally {
    rmSync(path, { force: true });
    queue.mockRestore();
    locked.mockRestore();
  }
});

// Regression case preferences-inbox-rereads: his inbox was kept under a key that never saw `settings.json`, so a
// preference he changed (`askWithinDays`, `minInterruptImpact`) showed only once another file moved.
test("preferences-inbox-rereads: the checks' key moves when he changes a preference", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const locked = spyOn(lock, "isLocked").mockReturnValue(false);
  try {
    const { key } = await decisionsAndKeyNow(null);
    changeSetting({ preferences: { askWithinDays: 7 } }, "test");
    expect((await decisionsAndKeyNow(null)).key).not.toBe(key);
  } finally {
    setSettings({ preferences: null });
    queue.mockRestore();
    locked.mockRestore();
  }
});
