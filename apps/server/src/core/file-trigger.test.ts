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
      // FSEvents may split a burst's events up to ~50 ms apart.
      debounceMs: 100,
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

test("a burst of 20 appends runs the job well under a second after, once or twice (FSEvents may split a burst), never per append", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  const at = Date.now();
  for (let i = 0; i < 20; i += 1) {
    appendFileSync(path, `{"n":${i}}\n`);
  }
  expect(await until(() => runs.length === before + 1)).toBe(true);
  expect((runs[before] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(1000);
  await Bun.sleep(300);
  expect(runs.length - before).toBeLessThanOrEqual(2);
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

const missesIn = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.filter(([kind]) => kind === "trigger.missed");

test("a deaf watch (dead, or a Mac asleep) is caught by the next fallback at once, counted as missed, and armed again", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const { path, runs } = await started(800);
  deaf.mockRestore();
  appendFileSync(path, "{}\n");
  await Bun.sleep(100);
  // Nothing heard it.
  expect(runs).toHaveLength(1);
  // The next fallback runs it, however young the change.
  expect(await until(() => runs.length === 2, 1500)).toBe(true);
  // No watch event came for it by a later fallback, past its grace: missed, once.
  expect(await until(() => missesIn(log).length === 1, 3000)).toBe(true);
  expect(missesIn(log)).toEqual([
    ["trigger.missed", { job: "test.job", watching: true }],
  ]);
  // Armed again: the next change runs at once, not on the fallback.
  await Bun.sleep(50);
  const ran = runs.length;
  const at = Date.now();
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === ran + 1)).toBe(true);
  expect((runs[ran] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(250);
  expect(missesIn(log)).toHaveLength(1);
  log.mockRestore();
});

test("a watch that errors is armed again by the fallback", async () => {
  const real = fs.watch;
  const made: fs.FSWatcher[] = [];
  const watches = spyOn(fs, "watch").mockImplementation(((
    ...args: Parameters<typeof fs.watch>
  ) => {
    const w = real(...args);
    made.push(w);
    return w;
  }) as typeof fs.watch);
  const { path, runs } = await started(200);
  expect(made).toHaveLength(1);
  made[0]?.emit("error", new Error("made-up"));
  // The fallback arms a new one.
  expect(await until(() => made.length === 2, 1000)).toBe(true);
  watches.mockRestore();
  await Bun.sleep(50);
  const ran = runs.length;
  const at = Date.now();
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === ran + 1)).toBe(true);
  expect((runs[ran] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(150);
});

test("a fallback during a run is kept: it runs once that run ends", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let release: () => void = () => undefined;
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 100,
      job: "test.job",
      path,
      run: async () => {
        runs += 1;
        if (runs === 1) {
          await new Promise<void>((done) => {
            release = done;
          });
        }
      },
    })
  );
  // The run at start holds past a fallback.
  await Bun.sleep(150);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs === 2, 50)).toBe(true);
});

test("a change a deaf watch missed during a long run is still counted missed once the run ends", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let release: () => void = () => undefined;
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 100,
      job: "test.job",
      path,
      run: async () => {
        runs += 1;
        if (runs === 1) {
          await new Promise<void>((done) => {
            release = done;
          });
        }
      },
    })
  );
  // During the run at start: a change nothing hears, then a fallback (it waits for the run).
  await Bun.sleep(20);
  appendFileSync(path, "{}\n");
  await Bun.sleep(1100);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs === 2, 100)).toBe(true);
  expect(missesIn(log)).toHaveLength(1);
  deaf.mockRestore();
  log.mockRestore();
});

test("a change a live watch heard during a long run is no miss, though a fallback came too", async () => {
  const log = spyOn(logs, "log");
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let release: () => void = () => undefined;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 100,
    job: "test.job",
    path,
    run: async () => {
      runs += 1;
      if (runs === 1) {
        await new Promise<void>((done) => {
          release = done;
        });
      }
    },
  });
  await Bun.sleep(150);
  appendFileSync(path, "{}\n");
  await Bun.sleep(1100);
  release();
  expect(await until(() => runs === 2, 100)).toBe(true);
  await Bun.sleep(300);
  expect(missesIn(log)).toHaveLength(0);
  // Stopped during a run with a fallback due: nothing judged or run after.
  runs = 0;
  appendFileSync(path, "{}\n");
  await Bun.sleep(1200);
  expect(runs).toBe(1);
  stop();
  release();
  await Bun.sleep(300);
  expect(runs).toBe(1);
  expect(missesIn(log)).toHaveLength(0);
  log.mockRestore();
});

test("a change heard during a run, then one a watch gone deaf missed, is counted missed once", async () => {
  const log = spyOn(logs, "log");
  const real = fs.watch;
  const made: fs.FSWatcher[] = [];
  const watches = spyOn(fs, "watch").mockImplementation(((
    ...args: Parameters<typeof fs.watch>
  ) => {
    const w = real(...args);
    made.push(w);
    return w;
  }) as typeof fs.watch);
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let release: () => void = () => undefined;
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 100,
      job: "test.job",
      path,
      run: () =>
        new Promise<void>((done) => {
          release = done;
        }),
    })
  );
  await Bun.sleep(150);
  appendFileSync(path, "{}\n");
  await Bun.sleep(150);
  // Deaf without an error: the next change is heard by nothing.
  made[0]?.close();
  appendFileSync(path, "{}\n");
  expect(await until(() => missesIn(log).length === 1, 3000)).toBe(true);
  release();
  watches.mockRestore();
  log.mockRestore();
});

test("a change found by a fallback is never counted missed after its stop", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 300,
    job: "test.job",
    path,
    run: () => {
      runs += 1;
    },
  });
  deaf.mockRestore();
  appendFileSync(path, "{}\n");
  // Found (and run) by the first fallback; stopped before the one that would count it.
  expect(await until(() => runs === 2, 1000)).toBe(true);
  stop();
  await Bun.sleep(1500);
  expect(runs).toBe(2);
  expect(missesIn(log)).toHaveLength(0);
  log.mockRestore();
});

test("runs never overlap, a change during one runs it once more, and none runs after its stop", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let busy = 0;
  let most = 0;
  let runs = 0;
  let release: () => void = () => undefined;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 60_000,
    job: "test.job",
    path,
    run: async () => {
      runs += 1;
      busy += 1;
      most = Math.max(most, busy);
      await new Promise<void>((done) => {
        release = done;
      });
      busy -= 1;
    },
  });
  // The run at start holds; two changes meanwhile, far enough apart to be two timers.
  await Bun.sleep(50);
  appendFileSync(path, "{}\n");
  await Bun.sleep(80);
  appendFileSync(path, "{}\n");
  await Bun.sleep(80);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs === 2)).toBe(true);
  stop();
  release();
  await Bun.sleep(150);
  expect(runs).toBe(2);
  expect(most).toBe(1);
});
