import { afterEach, expect, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fs from "node:fs";
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onFileChange } from "./file-trigger";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as logs from "./log";

// Regression case: trigger-reliability. The real trigger path: a real watch on a temp folder, real writes.

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
});

/** A trigger on a fresh file, counting its runs, once the run at start and the file's own creation went through. */
async function started(fallbackMs = 60_000) {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  const runs: number[] = [];
  stops.push(
    onFileChange({
      debounceMs: 50,
      fallbackMs,
      job: "test.job",
      path,
      run: () => runs.push(Date.now()),
    })
  );
  await Bun.sleep(150);
  return { path, runs };
}

const until = async (done: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting on a real watch
    await Bun.sleep(10);
  }
  return done();
};

test("a burst of appends runs the job once, well under a second after", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  const at = Date.now();
  for (let i = 0; i < 20; i += 1) {
    appendFileSync(path, `{"n":${i}}\n`);
  }
  expect(await until(() => runs.length === before + 1)).toBe(true);
  expect((runs[before] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(1000);
  await Bun.sleep(300);
  expect(runs).toHaveLength(before + 1);
});

test("a file replaced by an atomic rename still triggers, then and after", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  writeFileSync(`${path}.tmp`, "{}\n");
  renameSync(`${path}.tmp`, path);
  expect(await until(() => runs.length === before + 1)).toBe(true);
  await Bun.sleep(100);
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === before + 2)).toBe(true);
});

test("a deaf watch (dead, or a Mac asleep) is caught by the fallback, counted as missed, and armed again", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const { path, runs } = await started(300);
  deaf.mockRestore();
  appendFileSync(path, "{}\n");
  await Bun.sleep(200);
  // Nothing heard it, and a change under a second old is left to the watch.
  expect(runs).toHaveLength(1);
  expect(await until(() => runs.length === 2, 3000)).toBe(true);
  expect(log.mock.calls.filter(([kind]) => kind === "trigger.missed")).toEqual([
    ["trigger.missed", { job: "test.job", watching: true }],
  ]);
  // Armed again: the next change runs at once, not on the fallback.
  await Bun.sleep(50);
  const at = Date.now();
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === 3)).toBe(true);
  expect((runs[2] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(250);
  log.mockRestore();
});
